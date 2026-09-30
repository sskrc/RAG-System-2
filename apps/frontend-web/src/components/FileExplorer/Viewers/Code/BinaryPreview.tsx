import React, { useCallback, useEffect, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, isApiError } from '../../../../lib/api';
import { Terminal, Database, Loader2, AlertCircle } from 'lucide-react';
import ViewModeTabs from '../Common/ViewModeTabs';
import { formatSize } from '../../../../utils/fileUtils';
import { buildContentUrl } from '../Common/fileUrls';
import StatusPane from '../../../common/StatusPane';
import { disassembleX86, makeCapstone, parsePeDisasmTarget, readU32, type CapstoneModuleShape } from './peDisasm';

interface BinaryPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    /** Handed to every viewer by the registry; this one builds no sub-paths. */
    shareSubPath?: string;
}

interface WabtInstance {
    readWasm: (data: Uint8Array, options: { readDebugNames: boolean }) => {
        toText: (options: { foldExprs: boolean; inlineExport: boolean }) => string;
    };
}

type WabtFactory = () => WabtInstance | Promise<WabtInstance>;
type WabtModuleShape = WabtInstance & {
    default?: WabtFactory | WabtInstance;
};

const PREVIEW_RANGE_BYTES = 64 * 1024;
const DISASM_BYTES_PER_INSN = 32;
const HEX_BYTES_PER_ROW = 16;
const HEX_ROW_HEIGHT = 21;
const HEX_OVERSCAN_ROWS = 32;
const LOAD_MORE_SCROLL_RATIO = 0.8;

const concatUint8Arrays = (left: Uint8Array, right: Uint8Array): Uint8Array => {
    if (left.length === 0) return right;
    if (right.length === 0) return left;

    const merged = new Uint8Array(left.length + right.length);
    merged.set(left, 0);
    merged.set(right, left.length);
    return merged;
};

const parseContentRangeTotal = (value?: string): number | null => {
    if (!value) return null;

    const match = value.match(/bytes\s+\d+-\d+\/(\d+|\*)/i);
    if (!match || match[1] === '*') return null;

    const total = Number(match[1]);
    return Number.isFinite(total) ? total : null;
};

const getErrorMessage = (err: unknown): string => {
    // ApiError.message is already the backend's text when it sent any.
    if (isApiError(err)) return err.message;
    return err instanceof Error ? err.message : String(err);
};

const isLikelyExecutableBinary = (filename: string, data: Uint8Array | null): boolean => {
    const lower = filename.toLowerCase();
    const ext = lower.split('.').pop() || '';

    // Fast extension-based allowlist (used before binary payload is loaded).
    if (['exe', 'dll', 'so', 'dylib', 'elf', 'wasm', 'o', 'obj', 'out'].includes(ext)) {
        return true;
    }

    if (!data || data.length < 4) return false;

    // WASM magic: \0asm
    if (data[0] === 0x00 && data[1] === 0x61 && data[2] === 0x73 && data[3] === 0x6d) return true;
    // ELF magic
    if (data[0] === 0x7f && data[1] === 0x45 && data[2] === 0x4c && data[3] === 0x46) return true;
    // Mach-O + FAT Mach-O magics
    const magic = readU32(data, 0) >>> 0;
    if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca].includes(magic)) return true;
    // PE magic (MZ + PE signature)
    if (data[0] === 0x4d && data[1] === 0x5a) {
        const peOff = readU32(data, 0x3c);
        if (peOff > 0 && peOff + 4 <= data.length) {
            if (data[peOff] === 0x50 && data[peOff + 1] === 0x45 && data[peOff + 2] === 0x00 && data[peOff + 3] === 0x00) {
                return true;
            }
        }
    }

    return false;
};

const BinaryPreview: React.FC<BinaryPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const [viewMode, setViewMode] = useState<'hex' | 'disasm'>('hex');
    const [binaryData, setBinaryData] = useState<Uint8Array | null>(null);
    const [disasmText, setDisasmText] = useState<string | null>(null);
    const [fileSize, setFileSize] = useState<number | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadingMore, setLoadingMore] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [maxInsns, setMaxInsns] = useState(2000);
    const [truncated, setTruncated] = useState(false);
    const [hexTargetBytes, setHexTargetBytes] = useState(PREVIEW_RANGE_BYTES);
    const [hexScrollTop, setHexScrollTop] = useState(0);
    const [hexViewportHeight, setHexViewportHeight] = useState(0);
    const canShowDisasm = useMemo(() => isLikelyExecutableBinary(filename, binaryData), [filename, binaryData]);
    const sourceUrl = useMemo(() => {
        return buildContentUrl(fileUuid, shareToken);
    }, [fileUuid, shareToken]);
    const currentIsWasm = useMemo(() => {
        return !!binaryData && binaryData.length >= 4 &&
            binaryData[0] === 0x00 &&
            binaryData[1] === 0x61 &&
            binaryData[2] === 0x73 &&
            binaryData[3] === 0x6d;
    }, [binaryData]);
    const desiredBytes = useMemo(() => {
        if (viewMode !== 'disasm') {
            return hexTargetBytes;
        }

        if (currentIsWasm && fileSize != null) {
            return fileSize;
        }

        return Math.max(PREVIEW_RANGE_BYTES, maxInsns * DISASM_BYTES_PER_INSN);
    }, [currentIsWasm, fileSize, hexTargetBytes, maxInsns, viewMode]);

    useEffect(() => {
        if (!canShowDisasm && viewMode === 'disasm') {
            setViewMode('hex');
        }
    }, [canShowDisasm, viewMode]);

    useEffect(() => {
        setBinaryData(null);
        setDisasmText(null);
        setFileSize(null);
        setError(null);
        setHexTargetBytes(PREVIEW_RANGE_BYTES);
        setHexScrollTop(0);
        setHexViewportHeight(0);
        setMaxInsns(2000);
        setTruncated(false);
        setLoading(true);
        setLoadingMore(false);
    }, [sourceUrl]);

    const requestNextHexRange = useCallback(() => {
        if (viewMode !== 'hex' || loading || loadingMore || !binaryData) return;
        if (hexTargetBytes > binaryData.length) return;
        if (fileSize != null && binaryData.length >= fileSize) return;

        setHexTargetBytes(prev => {
            const base = Math.max(prev, binaryData.length);
            const next = base + PREVIEW_RANGE_BYTES;
            return fileSize != null ? Math.min(next, fileSize) : next;
        });
    }, [binaryData, fileSize, hexTargetBytes, loading, loadingMore, viewMode]);

    const handlePreviewScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
        const { scrollTop, clientHeight, scrollHeight } = event.currentTarget;

        if (viewMode === 'hex') {
            setHexScrollTop(scrollTop);
            setHexViewportHeight(clientHeight);
        }

        if (viewMode !== 'hex' || scrollHeight <= clientHeight) return;

        const scrolledRatio = (scrollTop + clientHeight) / scrollHeight;
        if (scrolledRatio >= LOAD_MORE_SCROLL_RATIO) {
            requestNextHexRange();
        }
    }, [requestNextHexRange, viewMode]);

    useEffect(() => {
        const abortController = new AbortController();

        const fetchData = async () => {
            const currentData = binaryData;
            const currentLength = currentData?.length ?? 0;
            const hasLoadedAllBytes = fileSize != null && currentLength >= fileSize;
            const targetBytes = fileSize != null ? Math.min(desiredBytes, fileSize) : desiredBytes;
            const needsMoreBytes = currentLength < targetBytes && !hasLoadedAllBytes;
            const isInitialLoad = currentLength === 0;

            if (isInitialLoad) {
                setLoading(true);
            } else if (needsMoreBytes) {
                setLoadingMore(true);
            }

            setError(null);
            try {
                let data = currentData;

                if (needsMoreBytes || isInitialLoad) {
                    const response = await apiClient.get(sourceUrl, {
                        responseType: 'arraybuffer',
                        headers: {
                            Range: `bytes=${currentLength}-${targetBytes - 1}`,
                        },
                        signal: abortController.signal,
                    });

                    const chunk = new Uint8Array(response.data);
                    data = currentLength > 0 && currentData ? concatUint8Arrays(currentData, chunk) : chunk;
                    if (abortController.signal.aborted) return;

                    setBinaryData(data);

                    const total = parseContentRangeTotal(response.headers?.['content-range']);
                    if (total != null) {
                        setFileSize(total);
                    } else if (response.status === 200 || chunk.length < (targetBytes - currentLength)) {
                        setFileSize(data.length);
                    }

                    return;
                }

                if (viewMode !== 'disasm' || !data) {
                    return;
                }

                if (data.length >= 4 &&
                    data[0] === 0x00 &&
                    data[1] === 0x61 &&
                    data[2] === 0x73 &&
                    data[3] === 0x6d) {
                    // WASM Path: Use WABT
                    // @ts-expect-error wabt's ESM runtime shape is broader than its TypeScript metadata here.
                    const wabtModule = await import('wabt') as WabtModuleShape;
                    const wabtFn = wabtModule.default || wabtModule;
                    const wabt = await (typeof wabtFn === 'function' ? wabtFn() : wabtFn);

                    if (abortController.signal.aborted) return;

                    const module = wabt.readWasm(data, { readDebugNames: true });
                    const result = module.toText({ foldExprs: false, inlineExport: true });

                    if (!abortController.signal.aborted) {
                        setDisasmText(result);
                        setTruncated(fileSize != null ? data.length < fileSize : false);
                    }
                } else {
                    // General Binary Path: Use Capstone
                    // @ts-expect-error capstone-js does not expose complete ESM TypeScript metadata.
                    const capstoneModuleRaw = await import('@alexaltea/capstone-js') as CapstoneModuleShape;
                    const capstoneModule = capstoneModuleRaw.default || capstoneModuleRaw;

                    const peTarget = parsePeDisasmTarget(data);
                    const cs = makeCapstone(capstoneModule, peTarget?.arch || 'x64');

                    if (abortController.signal.aborted) {
                        if (cs && typeof cs.close === 'function') cs.close();
                        return;
                    }

                    const disasmData = peTarget?.data || data;
                    const startAddress = peTarget?.startAddress ?? 0n;
                    let output = "";
                    if (peTarget) {
                        output += `; ${peTarget.label}\n`;
                        if (peTarget.arch === 'arm' || peTarget.arch === 'arm64' || peTarget.arch === 'unknown') {
                            output += '; note: non-x86 PE detected, using x86-64 fallback mode\n';
                        }
                        output += '\n';
                    }
                    const listing = disassembleX86(cs, disasmData, startAddress, maxInsns, () => abortController.signal.aborted);
                    output += listing.text;
                    const currentlyTruncated = (fileSize != null ? data.length < fileSize : false)
                        || (listing.offset < disasmData.length && listing.count >= maxInsns);

                    if (typeof cs.close === 'function') cs.close();

                    if (!abortController.signal.aborted) {
                        setDisasmText(output || "; No instructions found");
                        setTruncated(currentlyTruncated);
                    }
                }
            } catch (err: unknown) {
                if (abortController.signal.aborted) return;
                console.error('[BinaryPreview] Fetch error:', err);
                setError(getErrorMessage(err) || 'Failed to fetch data');
            } finally {
                if (!abortController.signal.aborted) {
                    setLoading(false);
                    setLoadingMore(false);
                }
            }
        };

        fetchData();

        return () => {
            abortController.abort();
        };
    }, [binaryData, desiredBytes, fileSize, maxInsns, sourceUrl, viewMode]);

    const hexDumpRows = useMemo(() => {
        if (!binaryData) return [];
        const totalRows = Math.ceil(binaryData.length / HEX_BYTES_PER_ROW);
        const viewportRows = Math.ceil((hexViewportHeight || 600) / HEX_ROW_HEIGHT);
        const startRow = Math.max(0, Math.floor(hexScrollTop / HEX_ROW_HEIGHT) - HEX_OVERSCAN_ROWS);
        const endRow = Math.min(totalRows, startRow + viewportRows + (HEX_OVERSCAN_ROWS * 2));
        const rows = [];

        for (let rowIndex = startRow; rowIndex < endRow; rowIndex++) {
            const i = rowIndex * HEX_BYTES_PER_ROW;
            const chunk = binaryData.slice(i, i + HEX_BYTES_PER_ROW);
            const address = i.toString(16).padStart(8, '0');
            const hex = Array.from(chunk).map(b => b.toString(16).padStart(2, '0')).join(' ');
            const ascii = Array.from(chunk).map(b => (b >= 32 && b <= 126) ? String.fromCharCode(b) : '.').join('');
            rows.push({ address, hex, ascii, rowIndex });
        }
        return rows as Array<{ address: string, hex: string, ascii: string, rowIndex: number }>;
    }, [binaryData, hexScrollTop, hexViewportHeight]);
    const hexTotalRows = binaryData ? Math.ceil(binaryData.length / HEX_BYTES_PER_ROW) : 0;
    const hasPartialLoad = binaryData != null && fileSize != null && binaryData.length < fileSize;
    const partialLoadText = hasPartialLoad && binaryData && fileSize != null
        ? t('preview.binary.loadedRange', { loaded: formatSize(binaryData.length), total: formatSize(fileSize) })
        : null;

    return (
        <div className="vw-shell" style={{ textAlign: 'left' }}>
            <div className="vw-bar">
                <ViewModeTabs
                    active={viewMode}
                    onChange={(key) => setViewMode(key as 'hex' | 'disasm')}
                    items={[
                        { key: 'hex', label: <><Database size={14} />{t('preview.binary.hexView')}</> },
                        ...(canShowDisasm ? [{ key: 'disasm', label: <><Terminal size={14} />{t('preview.binary.disassembly')}</> }] : [])
                    ]}
                />
            </div>

            <div className="vw-scroll" onScroll={handlePreviewScroll} style={{ flex: 1, overflow: 'auto', padding: 'var(--space-8)' }}>
                {loading ? (
                    <StatusPane tone="loading">{t('preview.binary.processing')}</StatusPane>
                ) : error ? (
                    <StatusPane tone="error" stacked={false} padded={false} icon={<AlertCircle size={24} />}>{error}</StatusPane>
                ) : viewMode === 'hex' ? (
                    /* The dump's three columns are OUR rendering of the bytes, not
                       anything the file says about its own colors, so they take the
                       syntax roles: the offset is the key that addresses the row,
                       the bytes are the plain ink `.vw-code` supplies, and the ASCII
                       gutter is the dim one. The font size stays at --text-3 rather
                       than the class's --text-2 because HEX_ROW_HEIGHT and the 720px
                       minimum are measured against it. */
                    <div className="vw-code" style={{ lineHeight: `${HEX_ROW_HEIGHT}px`, minWidth: '720px' }}>
                        <div style={{ position: 'relative', height: `${hexTotalRows * HEX_ROW_HEIGHT}px` }}>
                            {hexDumpRows.map((row) => (
                                <div
                                    key={row.rowIndex}
                                    style={{
                                        position: 'absolute',
                                        top: `${row.rowIndex * HEX_ROW_HEIGHT}px`,
                                        left: 0,
                                        height: `${HEX_ROW_HEIGHT}px`,
                                        display: 'flex',
                                        gap: 'var(--space-8)',
                                        whiteSpace: 'pre',
                                    }}
                                >
                                    <span className="vw-syn-key">{row.address}</span>
                                    <span>{row.hex.padEnd(47, ' ')}</span>
                                    <span className="vw-syn-comment">{row.ascii}</span>
                                </div>
                            ))}
                        </div>
                        {partialLoadText && (
                            <div style={{ marginTop: 'var(--space-4)', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                                {partialLoadText}
                            </div>
                        )}
                        {loadingMore && (
                            <div style={{ marginTop: 'var(--space-5)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--text-muted)' }}>
                                <Loader2 size={16} className="animate-spin" />
                                <span>{t('preview.binary.loadingNextRange')}</span>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="vw-code" style={{ lineHeight: 'var(--leading-normal)', textAlign: 'left' }}>
                        <div style={{ whiteSpace: 'pre-wrap', textAlign: 'left' }}>
                            {disasmText}
                        </div>
                        {partialLoadText && (
                            <div style={{ marginTop: 'var(--space-6)', color: 'var(--text-muted)', fontStyle: 'italic', textAlign: 'center' }}>
                                {partialLoadText}
                            </div>
                        )}
                        {truncated && (
                            <div style={{ marginTop: 'var(--space-8)', padding: 'var(--space-6)', borderTop: '1px solid var(--border-color)', textAlign: 'center' }}>
                                <div style={{ color: 'var(--text-muted)', marginBottom: 'var(--space-6)', fontStyle: 'italic' }}>
                                    {t('preview.binary.performanceLimit', { count: maxInsns })}
                                </div>
                                <button
                                    onClick={() => {
                                        setMaxInsns(prev => prev + 2000);
                                    }}
                                    disabled={loadingMore}
                                    className="ui-primary-action"
                                >
                                    {loadingMore ? (
                                        <>
                                            <Loader2 size={16} className="animate-spin" />
                                            {t('common.loading')}
                                        </>
                                    ) : (
                                        t('preview.binary.showMore', { count: 2000 })
                                    )}
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};

export default BinaryPreview;
