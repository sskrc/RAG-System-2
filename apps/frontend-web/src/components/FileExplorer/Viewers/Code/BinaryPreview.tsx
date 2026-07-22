import React, { useCallback, useEffect, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import axios from 'axios';
import { Terminal, Database, Loader2, AlertCircle } from 'lucide-react';
import ViewModeTabs from '../Common/ViewModeTabs';
import { formatSize } from '../../../../utils/fileUtils';

interface BinaryPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareSubPath?: string;
}

type PeArch = 'x86' | 'x64' | 'arm' | 'arm64' | 'unknown';

interface DisasmTarget {
    data: Uint8Array;
    startAddress: number;
    label: string;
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

interface CapstoneInstruction {
    address: number;
    bytes: number[];
    mnemonic: string;
    op_str: string;
}

interface CapstoneInstance {
    disasm: (chunk: Uint8Array, address: number, count: number) => CapstoneInstruction[];
    close?: () => void;
}

interface CapstoneModuleShape {
    Capstone?: new (arch: number, mode: number) => CapstoneInstance;
    ARCH_X86: number;
    MODE_32: number;
    MODE_64: number;
    default?: CapstoneModuleShape;
}

const readU16 = (buf: Uint8Array, off: number): number => {
    if (off + 2 > buf.length) return 0;
    return buf[off] | (buf[off + 1] << 8);
};

const readU32 = (buf: Uint8Array, off: number): number => {
    if (off + 4 > buf.length) return 0;
    return (buf[off]) | (buf[off + 1] << 8) | (buf[off + 2] << 16) | (buf[off + 3] << 24);
};

const readU64AsNumber = (buf: Uint8Array, off: number): number => {
    if (off + 8 > buf.length) return 0;
    const lo = readU32(buf, off) >>> 0;
    const hi = readU32(buf, off + 4) >>> 0;
    return hi * 0x100000000 + lo;
};

const mapMachineToArch = (machine: number): PeArch => {
    if (machine === 0x014c) return 'x86';
    if (machine === 0x8664) return 'x64';
    if (machine === 0x01c0) return 'arm';
    if (machine === 0xaa64) return 'arm64';
    return 'unknown';
};

const parsePeDisasmTarget = (buf: Uint8Array): (DisasmTarget & { arch: PeArch }) | null => {
    if (buf.length < 0x40 || buf[0] !== 0x4d || buf[1] !== 0x5a) return null; // MZ

    const peOff = readU32(buf, 0x3c);
    if (!peOff || peOff + 24 > buf.length) return null;
    if (buf[peOff] !== 0x50 || buf[peOff + 1] !== 0x45 || buf[peOff + 2] !== 0x00 || buf[peOff + 3] !== 0x00) return null; // PE\0\0

    const machine = readU16(buf, peOff + 4);
    const numberOfSections = readU16(buf, peOff + 6);
    const sizeOfOptionalHeader = readU16(buf, peOff + 20);
    const optionalOff = peOff + 24;
    const sectionTableOff = optionalOff + sizeOfOptionalHeader;
    if (sectionTableOff + numberOfSections * 40 > buf.length) return null;

    const magic = readU16(buf, optionalOff);
    const addressOfEntryPoint = readU32(buf, optionalOff + 16) >>> 0;
    const imageBase = magic === 0x20b
        ? readU64AsNumber(buf, optionalOff + 24)
        : readU32(buf, optionalOff + 28) >>> 0;

    type Section = {
        name: string;
        virtualAddress: number;
        virtualSize: number;
        rawSize: number;
        rawPtr: number;
        executable: boolean;
    };

    const sections: Section[] = [];
    for (let i = 0; i < numberOfSections; i++) {
        const base = sectionTableOff + i * 40;
        const nameBytes = buf.slice(base, base + 8);
        const nullTerm = nameBytes.indexOf(0);
        const name = new TextDecoder().decode(nullTerm >= 0 ? nameBytes.slice(0, nullTerm) : nameBytes).trim();
        const virtualSize = readU32(buf, base + 8) >>> 0;
        const virtualAddress = readU32(buf, base + 12) >>> 0;
        const rawSize = readU32(buf, base + 16) >>> 0;
        const rawPtr = readU32(buf, base + 20) >>> 0;
        const characteristics = readU32(buf, base + 36) >>> 0;
        const executable = (characteristics & 0x20000000) !== 0;

        if (rawSize > 0 && rawPtr < buf.length) {
            sections.push({ name, virtualAddress, virtualSize, rawSize, rawPtr, executable });
        }
    }

    if (!sections.length) return null;

    const containsEntry = (s: Section) => {
        const span = Math.max(s.virtualSize, s.rawSize);
        return addressOfEntryPoint >= s.virtualAddress && addressOfEntryPoint < (s.virtualAddress + span);
    };

    const picked = sections.find(s => s.executable && containsEntry(s))
        || sections.find(s => s.executable && s.name.toLowerCase() === '.text')
        || sections.find(s => s.executable)
        || sections[0];

    let sectionOffset = picked.rawPtr;
    let sectionAddress = picked.virtualAddress;
    if (containsEntry(picked)) {
        const delta = addressOfEntryPoint - picked.virtualAddress;
        sectionOffset = picked.rawPtr + delta;
        sectionAddress = addressOfEntryPoint;
    }

    const sectionEnd = Math.min(buf.length, picked.rawPtr + picked.rawSize);
    if (sectionOffset >= sectionEnd) return null;

    const label = `PE ${mapMachineToArch(machine)} / section ${picked.name || '(unnamed)'} / RVA 0x${sectionAddress.toString(16)}`;
    return {
        arch: mapMachineToArch(machine),
        data: buf.slice(sectionOffset, sectionEnd),
        startAddress: (imageBase + sectionAddress) >>> 0,
        label,
    };
};

const makeCapstone = (capstoneModule: CapstoneModuleShape, arch: PeArch): CapstoneInstance => {
    const Capstone = capstoneModule.Capstone;
    if (!Capstone) throw new Error('Capstone class not found in module');

    if (arch === 'x86') return new Capstone(capstoneModule.ARCH_X86, capstoneModule.MODE_32);
    if (arch === 'x64') return new Capstone(capstoneModule.ARCH_X86, capstoneModule.MODE_64);
    return new Capstone(capstoneModule.ARCH_X86, capstoneModule.MODE_64);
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
    if (axios.isAxiosError(err)) {
        const data = err.response?.data;
        return typeof data === 'string' ? data : err.message;
    }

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

const BinaryPreview: React.FC<BinaryPreviewProps> = ({ fileUuid, filename, shareToken, shareSubPath }) => {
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
        if (shareToken) {
            let url = `/api/v1/public/shares/${shareToken}/content`;
            const uuid = fileUuid?.trim();
            if (uuid) url += `?uuid=${encodeURIComponent(uuid)}`;
            return url;
        }
        return `/api/fs/files/${fileUuid}`;
    }, [fileUuid, shareToken, shareSubPath]);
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
                    const response = await axios.get(sourceUrl, {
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
                    const startAddress = peTarget?.startAddress || 0;
                    let output = "";
                    if (peTarget) {
                        output += `; ${peTarget.label}\n`;
                        if (peTarget.arch === 'arm' || peTarget.arch === 'arm64' || peTarget.arch === 'unknown') {
                            output += '; note: non-x86 PE detected, using x86-64 fallback mode\n';
                        }
                        output += '\n';
                    }
                    let offset = 0;
                    let insnCount = 0;
                    let currentlyTruncated = fileSize != null ? data.length < fileSize : false;

                    while (offset < disasmData.length && insnCount < maxInsns) {
                        const chunkSize = Math.min(128, disasmData.length - offset);
                        const chunk = disasmData.slice(offset, offset + chunkSize);

                        let instructions: CapstoneInstruction[] = [];
                        try {
                            instructions = cs.disasm(chunk, startAddress + offset, 0);
                        } catch {
                            // This is expected when encountering non-executable regions (headers, data, etc.)
                            // Our fallback logic below handles this by displaying as .byte
                            instructions = [];
                        }

                        if (instructions && instructions.length > 0) {
                            for (let i = 0; i < instructions.length; i++) {
                                if (insnCount >= maxInsns) {
                                    currentlyTruncated = true;
                                    break;
                                }
                                const insn = instructions[i];
                                const addrStr = insn.address.toString(16).padStart(8, '0');
                                const bytesStr = insn.bytes.map((b: number) => b.toString(16).padStart(2, '0')).join(' ').padEnd(20, ' ');
                                output += `${addrStr}:  ${bytesStr}  ${insn.mnemonic.padEnd(8, ' ')}${insn.op_str}\n`;
                                offset += insn.bytes.length;
                                insnCount++;
                            }
                        } else {
                            const addrStr = (startAddress + offset).toString(16).padStart(8, '0');
                            const byte = disasmData[offset];
                            const hex = byte.toString(16).padStart(2, '0');
                            output += `${addrStr}:  ${hex.padEnd(20, ' ')}  .byte 0x${hex}\n`;
                            offset += 1;
                            insnCount++;
                        }

                        if (abortController.signal.aborted) break;
                    }

                    if (offset < disasmData.length && insnCount >= maxInsns) {
                        currentlyTruncated = true;
                    }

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
        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: '#1e1e2e', color: '#d1d5db', fontFamily: 'monospace', textAlign: 'left' }}>
            <div style={{ height: '40px', borderBottom: '1px solid #333', display: 'flex', alignItems: 'center', padding: '0 16px', gap: '8px', background: '#252526' }}>
                <ViewModeTabs
                    active={viewMode}
                    onChange={(key) => setViewMode(key as 'hex' | 'disasm')}
                    items={[
                        { key: 'hex', label: <><Database size={14} />{t('preview.binary.hexView')}</> },
                        ...(canShowDisasm ? [{ key: 'disasm', label: <><Terminal size={14} />{t('preview.binary.disassembly')}</> }] : [])
                    ]}
                />
            </div>

            <div onScroll={handlePreviewScroll} style={{ flex: 1, overflow: 'auto', padding: '24px' }}>
                {loading ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', gap: '12px', color: 'var(--text-muted)' }}>
                        <Loader2 size={24} className="animate-spin" />
                        <span>{t('preview.binary.processing')}</span>
                    </div>
                ) : error ? (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', gap: '12px', color: '#fca5a5' }}>
                        <AlertCircle size={24} />
                        <span>{error}</span>
                    </div>
                ) : viewMode === 'hex' ? (
                    <div style={{ fontSize: '13px', lineHeight: `${HEX_ROW_HEIGHT}px`, minWidth: '720px' }}>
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
                                        gap: '24px',
                                        whiteSpace: 'pre',
                                    }}
                                >
                                    <span style={{ color: 'var(--accent-primary)', opacity: 0.8 }}>{row.address}</span>
                                    <span style={{ color: '#fff' }}>{row.hex.padEnd(47, ' ')}</span>
                                    <span style={{ color: '#888' }}>{row.ascii}</span>
                                </div>
                            ))}
                        </div>
                        {partialLoadText && (
                            <div style={{ marginTop: '8px', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                                {partialLoadText}
                            </div>
                        )}
                        {loadingMore && (
                            <div style={{ marginTop: '12px', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-muted)' }}>
                                <Loader2 size={16} className="animate-spin" />
                                <span>{t('preview.binary.loadingNextRange')}</span>
                            </div>
                        )}
                    </div>
                ) : (
                    <div style={{ fontSize: '13px', lineHeight: 1.5, color: '#e5e7eb', textAlign: 'left' }}>
                        <div style={{ whiteSpace: 'pre-wrap', textAlign: 'left' }}>
                            {disasmText}
                        </div>
                        {partialLoadText && (
                            <div style={{ marginTop: '16px', color: 'var(--text-muted)', fontStyle: 'italic', textAlign: 'center' }}>
                                {partialLoadText}
                            </div>
                        )}
                        {truncated && (
                            <div style={{ marginTop: '24px', padding: '16px', borderTop: '1px solid rgba(255,255,255,0.1)', textAlign: 'center' }}>
                                <div style={{ color: 'var(--text-muted)', marginBottom: '16px', fontStyle: 'italic' }}>
                                    {t('preview.binary.performanceLimit', { count: maxInsns })}
                                </div>
                                <button
                                    onClick={() => {
                                        setMaxInsns(prev => prev + 2000);
                                    }}
                                    disabled={loadingMore}
                                    style={{
                                        padding: '8px 24px',
                                        borderRadius: '8px',
                                        background: 'var(--accent-primary)',
                                        color: '#fff',
                                        border: 'none',
                                        cursor: loadingMore ? 'not-allowed' : 'pointer',
                                        fontSize: '14px',
                                        fontWeight: 500,
                                        boxShadow: '0 4px 12px rgba(99, 102, 241, 0.3)',
                                        opacity: loadingMore ? 0.7 : 1,
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '8px'
                                    }}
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
