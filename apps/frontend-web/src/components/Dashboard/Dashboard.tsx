import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
    Activity,
    Calendar,
    Check,
    Copy,
    Cpu,
    ExternalLink,
    Globe,
    HardDrive,
    Lock as LockIcon,
    Shield,
    Server,
    Database,
    Menu,
    Trash2,
    Zap
} from 'lucide-react';
import { api, apiClient, publishedPagePath, publishedPageUrl } from '../../lib/api';
import { copyTextToClipboard } from '../../utils/clipboard';
import { useTranslation } from 'react-i18next';
import { useConfig } from '../../contexts/ConfigContext';
import { useUser } from '../UserContext';
import ShareDeleteConfirmModal from '../FileExplorer/Modals/ShareDeleteConfirmModal';
import PublishDeleteConfirmModal from '../FileExplorer/Modals/PublishDeleteConfirmModal';
import BenchmarkCard from './BenchmarkCard';
import { BENCHMARK_PERFORMANCE_COLORS, describeBenchmarkPerformance } from './benchmarkPerformance';

interface QueueSummary {
    queue: string;
    pending: number;
    deferred: number;
    running: number;
    failed: number;
    waiting?: number;
    oldest_pending_seconds: number | null;
}

interface QueueTaskRow {
    id: string;
    queue: string;
    task_type: string;
    payload: any;
    claimed_by?: string | null;
    attempts?: number;
    running_seconds?: number | null;
    lease_remaining_seconds?: number | null;
    last_error?: string | null;
    age_seconds?: number;
}

interface QueueSlot {
    group: string;
    holder: string;
    slot: number;
    yielded: boolean;
    expires_in_seconds: number;
}

// Queues that belong to internal pipelines rather than model services; any
// other queue (including one for a newly added AI service) is treated as a
// model queue without editing this list.
const INTERNAL_QUEUES = ['rag_index', 'photo_index', 'rag_delete'];

interface QueueStatus {
    queues: QueueSummary[];
    running: QueueTaskRow[];
    next_pending: QueueTaskRow[];
    failed: QueueTaskRow[];
    slots: QueueSlot[];
    chat_priority_active: boolean;
}

const queueTaskTarget = (payload: any): string => {
    if (!payload || typeof payload !== 'object') return 'N/A';
    return payload.path || payload.filename || payload.uuid || 'N/A';
};

type QueueRunState = 'running' | 'paused' | 'waitingGpu' | 'queued' | 'idle';

const QUEUE_STATE_COLORS: Record<QueueRunState, string> = {
    running: 'var(--success)',
    paused: 'var(--warning)',
    waitingGpu: 'var(--warning)',
    queued: 'var(--text-secondary)',
    idle: 'var(--text-muted)',
};

const formatQueueDuration = (seconds: number | null | undefined): string => {
    if (seconds === null || seconds === undefined || seconds < 0) return '';
    if (seconds < 60) return `${Math.floor(seconds)}s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
    return `${Math.floor(seconds / 3600)}h${Math.floor((seconds % 3600) / 60)}m`;
};

const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

const formatUptime = (seconds: number | undefined) => {
    if (seconds === undefined) return '...';
    const days = Math.floor(seconds / (24 * 3600));
    const hours = Math.floor((seconds % (24 * 3600)) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (days > 0) return `${days}d ${hours} h`;
    if (hours > 0) return `${hours}h ${minutes} m`;
    return `${minutes} m`;
};

type ServiceState = 'operational' | 'down' | 'warning' | 'not_monitored' | 'not_configured';

type ServiceTopologyNode = {
    key: string;
    name: string;
    state: ServiceState;
    port?: string;
    detail?: string;
    label?: string;
    chips?: string[];
    important?: boolean;
    error?: string;
    dependency?: boolean;
    children?: ServiceTopologyNode[];
};

const getServicePalette = (state: ServiceState) => {
    switch (state) {
        case 'operational':
            return {
                accent: 'var(--success)',
                background: 'var(--success-soft)',
                border: 'var(--success-border)',
                // Ring and drop are the same wash on purpose: the two alphas
                // they were written with (0.18 / 0.08) both land on --*-soft.
                glow: '0 0 0 1px var(--success-soft), 0 12px 24px var(--success-soft)',
            };
        case 'warning':
            return {
                accent: 'var(--warning)',
                background: 'var(--warning-soft)',
                border: 'var(--warning-border)',
                glow: '0 0 0 1px var(--warning-soft), 0 12px 24px var(--warning-soft)',
            };
        case 'not_monitored':
            return {
                accent: 'var(--text-secondary)',
                background: 'var(--surface-hover)',
                border: 'var(--border-strong)',
                glow: 'none',
            };
        case 'not_configured':
            return {
                accent: 'var(--text-secondary)',
                background: 'var(--surface-active)',
                border: 'var(--border-strong)',
                glow: 'none',
            };
        case 'down':
        default:
            return {
                accent: 'var(--danger)',
                background: 'var(--danger-soft)',
                border: 'var(--danger-border)',
                glow: '0 0 0 1px var(--danger-soft), 0 12px 24px var(--danger-soft)',
            };
    }
};

import StorageTreemap from './StorageTreemap';
import OverlayScrollbar from '../common/OverlayScrollbar';

interface PublishedPage {
    slug: string;
    inode_id: number;
    is_dir: boolean;
    owner_uid: number;
    has_password: boolean;
    expires_at: number | null;
}

interface ShareItem {
    token: string;
    inode_id: number;
    inode_name: string;
    has_password: boolean;
    expires_at: number | null;
    created_at: number;
}

interface AiWorkerOcrStatus {
    provider?: string;
    configured_device?: string;
    device?: string;
    actual_device?: string;
    loaded?: boolean;
    supported_devices?: string[];
    status?: string;
    error?: string | null;
}

interface AiWorkerFaceStatus {
    provider?: string;
    backend?: string;
    device?: string;
    loaded?: boolean;
    execution_provider?: string;
    execution_providers?: string[];
    ctx_id?: number | null;
    det_size?: number;
    error?: string | null;
}

interface AiWorkerStatus {
    status?: string;
    available?: boolean;
    error?: string | null;
    worker_status?: string;
    base_url?: string;
    latency_ms?: number;
    monitored_by?: string;
    ocr?: AiWorkerOcrStatus;
    face?: AiWorkerFaceStatus;
}

interface StartupBenchmarkItem {
    key: string;
    /// Display name for keys the label switch does not know: one item per
    /// LLM model row, named by the row.
    label?: string | null;
    enabled?: boolean;
    status?: string;
    binary?: string | null;
    backend?: string | null;
    duration_ms?: number;
    metric_label?: string | null;
    metric_value?: number | null;
    detail?: string | null;
    error?: string | null;
}

interface StartupBenchmarksStatus {
    status?: string;
    items?: StartupBenchmarkItem[];
}

// One entry per backend service from /api/fs/system/services. The set is
// registry-driven on the backend, so the dashboard renders whatever arrives
// and newly added services are monitored without frontend changes.
interface ServiceHealthItem {
    id: string;
    service: string;
    kind: 'core' | 'infra' | 'ai' | string;
    group?: string;
    url?: string;
    status: string;
    available: boolean;
    latency_ms?: number;
    error?: string;
    version?: string;
    // An AI service occupied by an inference: healthy, but not free. Without
    // this a long transcription used to read as an outage.
    busy?: boolean;
    // LLM endpoints: the models the endpoint table lists on this url.
    models?: string[];
}

const Dashboard: React.FC<{ onMenuClick?: () => void }> = ({ onMenuClick }) => {
    const { t } = useTranslation();
    const { config } = useConfig();
    const { user } = useUser();
    const dashScrollRef = useRef<HTMLDivElement | null>(null);
    const [status, setStatus] = useState<any>(null);
    const [systemStats, setSystemStats] = useState<any>(null);
    const [diskUsage, setDiskUsage] = useState<any>(null);
    const [queueStatus, setQueueStatus] = useState<QueueStatus | null>(null);
    const [publishedPages, setPublishedPages] = useState<PublishedPage[]>([]);
    const [publishedPagesLoading, setPublishedPagesLoading] = useState(false);
    const [publishedPagesError, setPublishedPagesError] = useState<string | null>(null);
    const [copiedSlug, setCopiedSlug] = useState<string | null>(null);
    const [shares, setShares] = useState<ShareItem[]>([]);
    const [sharesLoading, setSharesLoading] = useState(false);
    const [sharesError, setSharesError] = useState<string | null>(null);
    const [copiedToken, setCopiedToken] = useState<string | null>(null);
    const [shareToDelete, setShareToDelete] = useState<string | null>(null);
    const [publishToDelete, setPublishToDelete] = useState<string | null>(null);
    const [monitoredServices, setMonitoredServices] = useState<ServiceHealthItem[] | null>(null);
    const [serviceStatus, setServiceStatus] = useState({
        rust: false,
        rustError: undefined as string | undefined,
        aiWorker: 'not_monitored' as ServiceState,
        aiWorkerError: undefined as string | undefined,
        qdrant: 'not_monitored' as ServiceState,
        qdrantLatencyMs: undefined as number | undefined,
        qdrantMonitoredBy: undefined as string | undefined,
        qdrantBaseUrl: undefined as string | undefined,
        qdrantError: undefined as string | undefined,
        ollama: false,
        ollamaVersion: undefined as string | undefined,
        ollamaLatencyMs: undefined as number | undefined,
        ollamaMonitoredBy: undefined as string | undefined,
        ollamaError: undefined as string | undefined,
        office: 'down' as 'operational' | 'down' | 'unauthorized' | 'not_configured',
        officeError: undefined as string | undefined
    });
    const isAdmin = user?.is_admin === true;
    const hasObjectBackend = config?.has_object_backend !== false;
    const aiHardwareDevice = status?.models?.chat?.device || status?.models?.caption?.device || status?.models?.embedding?.device;

    // navigator.clipboard is missing over plain HTTP: these copied nothing
    // and still showed the check mark (PA-260).
    const copyPublishedUrl = async (slug: string) => {
        if (!(await copyTextToClipboard(publishedPageUrl(slug)))) {
            alert(t('common.clipboardFailed'));
            return;
        }
        setCopiedSlug(slug);
        setTimeout(() => setCopiedSlug(null), 1500);
    };
    const copyShareUrl = async (token: string) => {
        if (!(await copyTextToClipboard(`${window.location.origin}/share/${token}`))) {
            alert(t('common.clipboardFailed'));
            return;
        }
        setCopiedToken(token);
        setTimeout(() => setCopiedToken(null), 1500);
    };

    const fuseMetrics = React.useMemo(() => {
        if (!systemStats?.storage) return null;
        const pools = systemStats.storage.pools || [];
        const fusePerf = systemStats.storage.fuse_performance || null;

        const rawMaxRead = Math.max(0, ...pools.map((p: any) => p.performance?.seq_read_mbps || 0));
        const rawMaxWrite = Math.max(0, ...pools.map((p: any) => p.performance?.seq_write_mbps || 0));

        const overheadRead = (fusePerf && rawMaxRead > 0) ? (1 - fusePerf.seq_read_mbps / rawMaxRead) * 100 : 0;
        const overheadWrite = (fusePerf && rawMaxWrite > 0) ? (1 - fusePerf.seq_write_mbps / rawMaxWrite) * 100 : 0;

        return {
            rawMaxRead,
            rawMaxWrite,
            fusePerf,
            overheadRead,
            overheadWrite
        };
    }, [systemStats]);

    useEffect(() => {
        const fetchPublishedPages = async () => {
            setPublishedPagesLoading(true);
            try {
                const resp = await apiClient.get(api.fs('pages'), { timeout: 3000 });
                setPublishedPages(Array.isArray(resp.data) ? resp.data : []);
                setPublishedPagesError(null);
            } catch (err) {
                console.error('Failed to fetch published pages:', err);
                setPublishedPagesError(err instanceof Error ? err.message : String(err));
            } finally {
                setPublishedPagesLoading(false);
            }
        };

        fetchPublishedPages();
        const interval = setInterval(fetchPublishedPages, 30000);
        return () => clearInterval(interval);
    }, []);

    useEffect(() => {
        const fetchShares = async () => {
            setSharesLoading(true);
            try {
                const resp = await apiClient.get(api.fs('shares'), { timeout: 3000 });
                setShares(Array.isArray(resp.data) ? resp.data : []);
                setSharesError(null);
            } catch (err) {
                console.error('Failed to fetch shares:', err);
                setSharesError(err instanceof Error ? err.message : String(err));
            } finally {
                setSharesLoading(false);
            }
        };

        fetchShares();
        const interval = setInterval(fetchShares, 30000);
        return () => clearInterval(interval);
    }, []);

    // SSE for Real-time Task Updates
    useEffect(() => {
        if (!isAdmin) return;

        // Initial fetch to avoid the 2s SSE delay
        const fetchInitialStatus = async () => {
            try {
                const res = await apiClient.get(api.fs('tasks/status'));
                setQueueStatus(res.data);
            } catch (e) {
                console.error('Failed to fetch initial queue status', e);
            }
        };
        fetchInitialStatus();

        console.log('Connecting to Task SSE...');
        const eventSource = new EventSource(api.fs('tasks/events'), { withCredentials: true });

        eventSource.onmessage = (event) => {
            try {
                const data = JSON.parse(event.data);
                if (data.error) {
                    console.error('SSE Error from server:', data.error);
                } else {
                    setQueueStatus(data);
                    // Use SSE success to infer Rust API is up
                    setServiceStatus(prev => ({ ...prev, rust: true, rustError: undefined }));
                }
            } catch (e) {
                console.error('Failed to parse SSE data:', e);
            }
        };

        eventSource.onerror = (err) => {
            console.error('SSE Connection failed:', err);
            setServiceStatus(prev => ({ ...prev, rust: false, rustError: 'SSE Disconnected' }));
            eventSource.close();
        };

        return () => {
            console.log('Closing Task SSE...');
            eventSource.close();
        };
    }, [isAdmin]);

    // [Problem 13] Optimized Tiered Polling
    useEffect(() => {
        const fetchInitialInfo = async () => {
            try {
                const resp = await apiClient.get(api.fs('system/stats'), { timeout: 2000 });
                setSystemStats(resp.data);
                setServiceStatus(prev => ({ ...prev, rust: true, rustError: undefined }));
            } catch (err) {
                console.error('Failed to fetch initial system stats:', err);
            }
        };

        // Every poll below carries its own timeout and they are independent,
        // so they run concurrently: one slow endpoint must not delay the rest
        // of the dashboard behind it.
        const fetchAiStatus = async () => {
            try {
                const resp = await apiClient.get(api.fs('ai/status'), { timeout: 2000 });
                setStatus(resp.data);
                // The chat LLM, whichever provider serves it (ollama or an
                // OpenAI-compatible server). Older backends only have `ollama`.
                const ollama = resp.data.chat_backend || resp.data.ollama || {};
                const aiWorker = (resp.data.ai_worker || {}) as AiWorkerStatus;
                const qdrant = resp.data.qdrant || {};
                const qdrantStatus = typeof qdrant.status === 'string' ? qdrant.status : undefined;
                setServiceStatus(prev => ({
                    ...prev,
                    aiWorker: getAiWorkerState(aiWorker),
                    aiWorkerError: typeof aiWorker.error === 'string' && aiWorker.error.trim().length > 0 ? aiWorker.error : undefined,
                    qdrant: qdrantStatus === 'ok' || qdrantStatus === 'operational'
                        ? 'operational'
                        : qdrantStatus === 'disabled'
                            ? 'not_configured'
                        : qdrantStatus === 'unknown'
                            ? 'not_monitored'
                            : qdrantStatus === 'warning'
                                ? 'warning'
                                : qdrantStatus?.startsWith('http_')
                                    ? 'down'
                                    : qdrantStatus === 'down'
                                        ? 'down'
                                        : qdrantStatus
                                            ? 'warning'
                                            : 'not_monitored',
                    qdrantLatencyMs: typeof qdrant.latency_ms === 'number' ? qdrant.latency_ms : undefined,
                    qdrantMonitoredBy: typeof qdrant.monitored_by === 'string' ? qdrant.monitored_by : undefined,
                    qdrantBaseUrl: typeof qdrant.base_url === 'string' ? qdrant.base_url : undefined,
                    qdrantError: typeof qdrant.error === 'string' && qdrant.error.trim().length > 0 ? qdrant.error : undefined,
                    ollama: ollama.status === 'operational' || ollama.available === true,
                    ollamaVersion: ollama.version,
                    ollamaLatencyMs: typeof ollama.latency_ms === 'number' ? ollama.latency_ms : undefined,
                    ollamaMonitoredBy: typeof ollama.monitored_by === 'string' ? ollama.monitored_by : undefined,
                    ollamaError: ollama.error
                }));
            } catch (err) {
                console.error('AI Service down:', err);
                setServiceStatus(prev => ({
                    ...prev,
                    aiWorker: 'down',
                    aiWorkerError: err instanceof Error ? err.message : String(err),
                    qdrant: 'down',
                    qdrantLatencyMs: undefined,
                    qdrantMonitoredBy: undefined,
                    qdrantBaseUrl: undefined,
                    qdrantError: err instanceof Error ? err.message : String(err),
                    ollama: false,
                    ollamaVersion: undefined,
                    ollamaLatencyMs: undefined,
                    ollamaMonitoredBy: undefined,
                    ollamaError: err instanceof Error ? err.message : String(err),
                }));
                setStatus(null);
            }

        };

        const fetchServiceHealth = async () => {
            // Registry-driven: the backend probes every configured service,
            // so additions show up here automatically.
            try {
                const resp = await apiClient.get(api.fs('system/services'), { timeout: 6000 });
                const services = Array.isArray(resp.data?.services) ? resp.data.services : [];
                setMonitoredServices(services);
            } catch (err) {
                console.error('Service health fetch failed:', err);
                setMonitoredServices(null);
            }

        };

        const fetchSystemStats = async () => {
            try {
                const resp = await apiClient.get(api.fs('system/stats'), { timeout: 2000 });
                setSystemStats(resp.data);
                setServiceStatus(prev => ({ ...prev, rust: true, rustError: undefined }));
            } catch (err) {
                console.error('Rust API status check failed:', err);
                setServiceStatus(prev => ({ ...prev, rust: false }));
            }

        };

        const fetchOfficeStatus = async () => {
            try {
                const officeResp = await apiClient.get(api.fs('system/office-status'), { timeout: 3000 });
                setServiceStatus(prev => ({
                    ...prev,
                    office: officeResp.data.status || 'down',
                    officeError: officeResp.data.error
                }));
            } catch (err) {
                setServiceStatus(prev => ({
                    ...prev,
                    office: 'down',
                    officeError: err instanceof Error ? err.message : String(err)
                }));
            }
        };

        const fetchVolatileStats = async () => {
            await Promise.allSettled([
                fetchAiStatus(),
                fetchServiceHealth(),
                fetchSystemStats(),
                fetchOfficeStatus(),
            ]);
        };

        const fetchHeavyStats = async () => {
            try {
                // The server walks every inode the user can see. A cold cache
                // takes far longer than the 5 s this used to allow, and the
                // walk is not cancelled when we give up, so a short timeout
                // just burned CPU and never produced a tree. The server's
                // cache outlives this poll interval, so one slow first call
                // makes every later one instant.
                const diskResp = await apiClient.get(api.fs('system/disk-usage'), { timeout: 120000 });
                setDiskUsage(diskResp.data);
            } catch (e) {
                console.error('Disk usage fetch failed:', e);
            }
        };

        fetchInitialInfo();
        fetchVolatileStats();
        fetchHeavyStats();

        const volatileInterval = setInterval(fetchVolatileStats, 15000); // 15s for service status/RAM
        // Below the server's disk-usage cache TTL (300s), so a poll is served
        // from cache rather than triggering a fresh walk every time.
        const heavyInterval = setInterval(fetchHeavyStats, 120000);

        return () => {
            clearInterval(volatileInterval);
            clearInterval(heavyInterval);
        };
    }, []);

    const mainStats = [
        { label: t('dashboard.stats.systemStatus'), value: serviceStatus.rust ? t('dashboard.stats.online') : t('dashboard.stats.offline'), icon: Shield, color: serviceStatus.rust ? 'var(--success)' : 'var(--danger)' },
        { label: t('dashboard.stats.aiHardware'), value: aiHardwareDevice || t('dashboard.stats.cpuMode'), icon: Server, color: aiHardwareDevice && (aiHardwareDevice.startsWith('cuda') || aiHardwareDevice === 'hip' || aiHardwareDevice === 'vulkan') ? 'var(--warning)' : aiHardwareDevice === 'remote' ? 'var(--info)' : 'var(--accent-primary)' },
        { label: t('dashboard.stats.ramUsage'), value: (systemStats && systemStats.memory) ? `${Math.round((systemStats.memory.used_bytes / systemStats.memory.total_bytes) * 100)}%` : '0%', icon: Cpu, color: 'var(--accent-secondary)' },
        { label: t('dashboard.stats.totalStorage'), value: (systemStats && systemStats.storage) ? formatBytes(systemStats.storage.pools.reduce((acc: any, p: any) => acc + (p.total_bytes || 0), 0)) : '0 B', icon: HardDrive, color: 'var(--warning)' },
    ];

    const describeRuntime = (entry?: { provider?: string; model?: string; device?: string }) => {
        if (!entry) return '...';
        if (entry.provider === 'disabled' || entry.provider === 'none') return 'disabled';
        if (!entry.model || entry.model === 'none') return '...';
        const provider = entry.provider ? ` (${entry.provider})` : '';
        const device = entry.device ? ` @ ${entry.device}` : '';
        return `${entry.model}${provider}${device}`;
    };

    const describeOcr = (entry?: AiWorkerOcrStatus) => {
        if (!entry) return '...';
        const provider = (entry.provider || 'ocr').trim();
        if (provider === 'disabled' || provider === 'none') return 'disabled';
        const configured = entry.configured_device && entry.configured_device !== 'none'
            ? entry.configured_device.trim()
            : undefined;
        const actual = entry.actual_device && entry.actual_device !== 'none'
            ? entry.actual_device.trim()
            : (entry.device && entry.device !== 'none' ? entry.device.trim() : undefined);
        const device = configured && actual && configured !== actual
            ? `${configured} → ${actual}`
            : actual || configured;
        const status = entry.status && !['ready', 'operational'].includes(entry.status)
            ? entry.status
            : entry.loaded === false
                ? 'unloaded'
                : undefined;
        return [provider, device, status].filter(Boolean).join(' · ');
    };

    const describeFace = (entry?: AiWorkerFaceStatus) => {
        if (!entry) return '...';
        const provider = (entry.provider || entry.backend || 'face').trim();
        if (provider === 'disabled' || entry.backend === 'disabled') return 'disabled';
        const runtime = entry.backend && entry.backend !== provider ? `${provider} (${entry.backend})` : provider;
        const executionProvider = entry.execution_provider || entry.execution_providers?.[0];
        const device = entry.device && entry.device !== 'none' ? entry.device.trim() : undefined;
        const status = entry.loaded === false ? 'unloaded' : undefined;
        return [runtime, executionProvider, device, status].filter(Boolean).join(' · ');
    };

    const getAiWorkerState = (entry?: AiWorkerStatus): ServiceState => {
        if (!entry) return 'not_monitored';
        const status = (entry.status || '').trim().toLowerCase();
        if (status === 'disabled') return 'not_configured';
        if (entry.available === true || status === 'operational') return 'operational';
        if (entry.error || status === 'down' || status === 'error' || status.startsWith('http_')) return 'down';
        return 'warning';
    };

    const getBenchmarkState = (entry?: StartupBenchmarkItem): ServiceState => {
        if (!entry) return 'not_monitored';
        const status = (entry.status || '').trim().toLowerCase();
        if (status === 'disabled') return 'not_configured';
        if (status === 'running' || status === 'pending') return 'warning';
        if (status === 'operational' || status === 'complete') return 'operational';
        if (status === 'error' || status === 'failed') return 'down';
        return entry.enabled === false ? 'not_configured' : 'warning';
    };

    const describeBenchmarkStatus = (entry?: StartupBenchmarkItem) => {
        if (!entry) return '...';
        const status = (entry.status || '').trim().toLowerCase();
        switch (status) {
            case 'operational':
                return t('dashboard.benchmarks.completed');
            case 'running':
                return t('dashboard.benchmarks.running');
            case 'pending':
                return t('dashboard.benchmarks.pending');
            case 'disabled':
                return t('dashboard.benchmarks.disabled');
            case 'error':
            case 'failed':
                return t('dashboard.benchmarks.error');
            case 'complete':
                return t('dashboard.benchmarks.complete');
            default:
                return status || t('dashboard.benchmarks.pending');
        }
    };

    const describeBenchmarkLabel = (item: StartupBenchmarkItem) => {
        const label = (item.label || '').trim();
        if (label) return label;
        switch (item.key) {
            case 'ollama':
                return t('dashboard.benchmarks.items.ollama');
            case 'openai':
                return t('dashboard.benchmarks.items.openai');
            case 'rag_embedding':
                return t('dashboard.benchmarks.items.ragAiEmbedding');
            case 'yomitoku':
                return t('dashboard.benchmarks.items.yomitoku');
            case 'face_detection':
                return t('dashboard.benchmarks.items.faceDetection');
            case 'photo_embedding':
                return t('dashboard.benchmarks.items.photoEmbedding');
            case 'image_upscale':
                return t('dashboard.benchmarks.items.imageUpscale');
            case 'whisper':
                return t('dashboard.benchmarks.items.whisper');
            default:
                return item.key;
        }
    };

    const formatBenchmarkDuration = (durationMs?: number) => {
        if (typeof durationMs !== 'number') return '...';
        return `${Math.round(durationMs).toLocaleString()} ms`;
    };

    const describeServiceState = (state: ServiceState) => {
        switch (state) {
            case 'operational':
                return t('dashboard.services.operational');
            case 'warning':
                return t('dashboard.services.unauthorized');
            case 'not_configured':
                return t('dashboard.services.not_configured');
            case 'not_monitored':
                return t('dashboard.services.notMonitored');
            case 'down':
            default:
                return t('dashboard.services.down');
        }
    };

    const describeServiceSubtitle = (_state: ServiceState, port?: string, detail?: string) => {
        const segments: string[] = [];
        if (port) {
            segments.push(t('dashboard.services.port', { port }));
        }
        if (detail) {
            segments.push(detail);
        }
        return segments.join(' · ');
    };

    const formatVersionTag = (version?: string) => {
        if (!version) return undefined;
        const trimmed = version.trim();
        if (!trimmed) return undefined;
        return trimmed.startsWith('v') ? trimmed : `v${trimmed}`;
    };

    const chatBackend = (status?.chat_backend || status?.ollama || {}) as { base_url?: string; provider?: string; model?: string };
    const chatBackendProvider = chatBackend.provider === 'openai' ? 'openai' : 'ollama';
    const ollamaEndpoint = chatBackend.base_url || 'http://127.0.0.1:11434';
    const aiWorkerStatus = (status?.ai_worker || {}) as AiWorkerStatus;
    const aiWorkerOcrStatus = (aiWorkerStatus.ocr || status?.models?.ocr) as AiWorkerOcrStatus | undefined;
    const aiWorkerFaceStatus = aiWorkerStatus.face;
    const aiWorkerLatencyTag = typeof aiWorkerStatus.latency_ms === 'number' ? `~${aiWorkerStatus.latency_ms} ms` : undefined;
    const ollamaVersionTag = formatVersionTag(serviceStatus.ollamaVersion);
    const ollamaLatencyTag = typeof serviceStatus.ollamaLatencyMs === 'number' ? `~${serviceStatus.ollamaLatencyMs} ms` : undefined;
    const qdrantLatencyTag = typeof serviceStatus.qdrantLatencyMs === 'number' ? `~${serviceStatus.qdrantLatencyMs} ms` : undefined;
    const startupBenchmarks = (status?.benchmarks || {}) as StartupBenchmarksStatus;
    const startupBenchmarkItems = Array.isArray(startupBenchmarks.items) ? startupBenchmarks.items : [];
    const startupBenchmarkOverallStatus = typeof startupBenchmarks.status === 'string'
        ? startupBenchmarks.status.trim().toLowerCase()
        : undefined;
    const startupBenchmarkOverallLabel = startupBenchmarkOverallStatus === 'complete'
        ? t('dashboard.benchmarks.complete')
        : startupBenchmarkOverallStatus === 'running'
            ? t('dashboard.benchmarks.running')
            : startupBenchmarkOverallStatus === 'pending'
                ? t('dashboard.benchmarks.pending')
                : startupBenchmarkOverallStatus === 'error'
                    ? t('dashboard.benchmarks.error')
                    : startupBenchmarkOverallStatus || t('dashboard.benchmarks.pending');
    const startupBenchmarkCompleted = startupBenchmarkItems.filter((item) => (item.status || '').trim().toLowerCase() === 'operational').length;

    const serviceStateFromHealth = (item: ServiceHealthItem): ServiceState => {
        const s = (item.status || '').trim().toLowerCase();
        if (s === 'operational' || item.available === true) return 'operational';
        if (s === 'disabled') return 'not_configured';
        if (s === 'down' || s === 'error' || s.startsWith('http_')) return 'down';
        return 'warning';
    };
    const servicePortFromUrl = (url?: string): string | undefined => {
        if (!url) return undefined;
        try {
            const parsed = new URL(url);
            return parsed.port || undefined;
        } catch {
            return undefined;
        }
    };
    const serviceHealthLabel = (item: ServiceHealthItem): string => {
        switch (item.service) {
            case 'office':
                return t('dashboard.stats.officeService');
            case 'ollama':
                return t('dashboard.services.ollama');
            case 'openai':
                return t('dashboard.services.openai');
            case 'qdrant':
                return t('dashboard.services.vectorDbQdrant');
            default:
                // Unknown/new services fall back to their registry name so
                // they render without a translation entry.
                return t(`dashboard.services.${item.service}`, { defaultValue: item.service });
        }
    };
    // Registry-driven topology: render every service the backend monitors.
    // Falls back to the legacy hardcoded set only while the services
    // endpoint has not answered (e.g. an older backend).
    const dynamicServiceChildren: ServiceTopologyNode[] | null = monitoredServices
        ? monitoredServices
            .filter((item) => item.kind !== 'core')
            .map((item) => ({
                key: item.id,
                name: serviceHealthLabel(item),
                state: serviceStateFromHealth(item),
                port: servicePortFromUrl(item.url),
                // Model rows on this url go into the detail line: as chips they
                // squeezed the url into a one-character-wide column.
                detail: item.error
                    || (Array.isArray(item.models) && item.models.length > 0
                        ? `${item.url} · ${item.models.join(', ')}`
                        : item.url),
                chips: [
                    formatVersionTag(item.version),
                    typeof item.latency_ms === 'number' ? `~${item.latency_ms} ms` : undefined,
                    item.busy === true ? t('dashboard.services.busy') : undefined,
                    item.kind === 'ai' ? item.group : undefined,
                ].filter(Boolean) as string[],
                important: item.kind === 'ai',
                error: item.error,
                dependency: true,
            }))
        : null;
    const coreServiceHealth = monitoredServices?.find((item) => item.kind === 'core');
    const serviceTopologyRoot: ServiceTopologyNode = {
        key: 'core-api',
        name: t('dashboard.services.coreApiRust'),
        state: serviceStatus.rust ? 'operational' : 'down',
        port: '3000',
        detail: serviceStatus.rustError || undefined,
        chips: [formatVersionTag(coreServiceHealth?.version)].filter(Boolean) as string[],
        children: dynamicServiceChildren ?? [
            {
                key: 'office',
                name: t('dashboard.stats.officeService'),
                state: serviceStatus.office === 'operational'
                    ? 'operational'
                    : serviceStatus.office === 'unauthorized'
                        ? 'warning'
                        : serviceStatus.office === 'not_configured'
                            ? 'not_configured'
                            : 'down',
                port: '9980',
                detail: serviceStatus.officeError,
                dependency: true,
            },
            {
                key: 'ollama',
                name: t(`dashboard.services.${chatBackendProvider}`),
                state: serviceStatus.ollama ? 'operational' : 'down',
                port: chatBackendProvider === 'ollama' ? '11434' : servicePortFromUrl(ollamaEndpoint),
                detail: ollamaEndpoint,
                chips: [chatBackend.model, ollamaVersionTag, ollamaLatencyTag].filter(Boolean) as string[],
                important: true,
                error: serviceStatus.ollamaError,
                dependency: true,
            },
            {
                key: 'qdrant',
                name: t('dashboard.services.vectorDbQdrant'),
                state: serviceStatus.qdrant,
                port: '6333',
                detail: serviceStatus.qdrantBaseUrl || serviceStatus.qdrantError,
                chips: [qdrantLatencyTag].filter(Boolean) as string[],
                important: true,
                error: serviceStatus.qdrantError,
                dependency: true,
            },
            {
                key: 'ai-worker',
                name: t('dashboard.services.aiServicePython'),
                state: serviceStatus.aiWorker,
                port: '8000',
                detail: serviceStatus.aiWorkerError || aiWorkerStatus.base_url,
                chips: [aiWorkerLatencyTag].filter(Boolean) as string[],
                important: true,
                error: serviceStatus.aiWorkerError,
                dependency: true,
            },
        ],
    };
    const showLegacyBenchmarks = false;

    const renderTopologyNode = (node: ServiceTopologyNode, depth = 0): React.ReactNode => {
        const palette = getServicePalette(node.state);
        const subtitle = describeServiceSubtitle(node.state, node.port, node.detail);
        const isRoot = depth === 0;
        const hasChildren = Array.isArray(node.children) && node.children.length > 0;
        const iconColor = isRoot ? 'var(--info)' : palette.accent;

        return (
            <div key={node.key} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                <motion.div
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.28 }}
                    style={{
                        padding: isRoot ? 'var(--space-6) var(--space-7)' : node.important ? 'var(--space-5) var(--space-6)' : 'var(--space-5)',
                        borderRadius: isRoot ? 'var(--radius-4)' : 'var(--radius-3)',
                        border: isRoot ? '1px solid var(--info-border)' : `1px solid ${palette.border}`,
                        /* An important node is marked by its border and glow, not by
                           carrying the status wash as a fill: the health chip inside
                           it is already that wash, and the two stacked put the chip's
                           label under AA in the light theme (4.10:1 measured). The
                           benchmark cards beside this one were already built this way
                           - surface + coloured border. */
                        background: isRoot
                            ? 'linear-gradient(180deg, var(--info-soft) 0%, var(--surface-color) 100%)'
                            : 'var(--surface-color)',
                        boxShadow: isRoot
                            ? '0 18px 40px var(--info-soft)'
                            : node.important
                                ? palette.glow
                                : 'none',
                        opacity: node.state === 'not_monitored' ? 0.9 : 1,
                        marginLeft: depth > 0 ? 'var(--space-5)' : 0,
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 'var(--space-5)' }}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-4)', minWidth: 0, flex: 1 }}>
                            <div style={{
                                color: iconColor,
                                fontSize: depth > 0 ? 'var(--text-4)' : 'var(--text-5)',
                                lineHeight: 'var(--leading-none)',
                                marginTop: depth > 0 ? 'var(--space-1)' : '0',
                            }}>
                                {isRoot ? <Shield size={16} /> : node.dependency ? '┗' : '•'}
                            </div>
                            <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 'var(--space-4)',
                                    flexWrap: 'wrap',
                                    fontSize: depth > 0 ? 'var(--text-2)' : 'var(--text-3)',
                                    fontWeight: 'var(--weight-bold)',
                                    lineHeight: 'var(--leading-tight)',
                                }}>
                                    <span>{node.name}</span>
                                    {node.label && (
                                        <span style={{
                                            fontSize: 'var(--text-1)',
                                            fontWeight: 'var(--weight-bold)',
                                            color: 'var(--text-secondary)',
                                            background: 'var(--surface-active)',
                                            border: '1px solid var(--border-strong)',
                                            borderRadius: 'var(--radius-pill)',
                                            padding: 'var(--space-1) var(--space-3)',
                                            letterSpacing: '0.04em',
                                        }}>
                                            {node.label}
                                        </span>
                                    )}
                                </div>
                                <div style={{
                                    fontSize: 'var(--text-2)',
                                    color: 'var(--text-muted)',
                                    marginTop: 'var(--space-2)',
                                    lineHeight: 'var(--leading-normal)',
                                    wordBreak: 'break-word',
                                }}>
                                    {subtitle}
                                    {node.error && <span style={{ color: 'var(--danger)', marginLeft: 'var(--space-4)' }}>[{node.error}]</span>}
                                </div>
                            </div>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 'var(--space-4)', flexShrink: 0 }}>
                            <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 'var(--space-3)',
                                padding: 'var(--space-2) var(--space-4)',
                                borderRadius: 'var(--radius-pill)',
                                background: palette.background,
                                border: `1px solid ${palette.border}`,
                                color: palette.accent,
                                fontSize: 'var(--text-2)',
                                fontWeight: 'var(--weight-bold)',
                                whiteSpace: 'nowrap',
                            }}>
                                <span style={{
                                    width: '7px',
                                    height: '7px',
                                    borderRadius: 'var(--radius-pill)',
                                    background: palette.accent,
                                    boxShadow: node.state === 'operational' ? `0 0 10px ${palette.accent}` : 'none',
                                }} />
                                {describeServiceState(node.state)}
                            </span>
                            {node.chips && node.chips.length > 0 && (
                                <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                    {node.chips.map((chip: string) => (
                                        <span key={chip} style={{
                                            fontSize: 'var(--text-1)',
                                            fontWeight: 'var(--weight-bold)',
                                            letterSpacing: '0.04em',
                                            color: 'var(--text-secondary)',
                                            background: 'var(--surface-hover)',
                                            border: '1px solid var(--border-color)',
                                            borderRadius: 'var(--radius-pill)',
                                            padding: 'var(--space-2) var(--space-4)',
                                            whiteSpace: 'nowrap',
                                        }}>
                                            {chip}
                                        </span>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </motion.div>

                {hasChildren && (
                    <div style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 'var(--space-4)',
                        marginLeft: 'var(--space-6)',
                        paddingLeft: 'var(--space-6)',
                        borderLeft: '1px solid var(--border-strong)',
                    }}>
                        {node.children!.map((child) => renderTopologyNode(child, depth + 1))}
                    </div>
                )}
            </div>
        );
    };

    return (
        <div
            ref={dashScrollRef}
            className="animate-fade flex flex-col overflow-auto dash-root ui-oscroll"
            style={{
                gap: 'var(--space-8)',
                minHeight: 'var(--app-viewport-height)',
                minWidth: 0,
                width: '100%',
                maxWidth: '100%',
                overflowX: 'hidden'
            }}
        >
            <header>
                <div className="flex justify-between items-center">
                    <div className="flex items-center" style={{ gap: 'var(--space-6)' }}>
                        {onMenuClick && (
                            <button
                                onClick={onMenuClick}
                                className="mobile-only-flex glass ui-drawer-button"
                            >
                                <Menu size={20} />
                            </button>
                        )}
                        <div>
                            <h2 style={{ fontSize: 'var(--text-page-title)', fontWeight: 'var(--weight-bold)' }}>{t('dashboard.title')}</h2>
                            <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--text-3)' }}>{t('dashboard.subtitle')}</p>
                        </div>
                    </div>
                </div>
            </header>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: 'var(--space-6)', minWidth: 0 }}>
                {mainStats.map((stat, i) => (
                    <motion.div
                        key={i}
                        whileHover={{ y: -4 }}
                        className="glass flex items-center"
                        style={{ padding: 'var(--space-8)', gap: 'var(--space-8)', minHeight: '100px', minWidth: 0 }}
                    >
                        <div className="flex items-center justify-center" style={{
                            width: '48px',
                            height: '48px',
                            borderRadius: 'var(--radius-3)',
                            background: 'var(--surface-color)',
                            color: stat.color,
                            border: '1px solid var(--border-color)',
                            flexShrink: 0
                        }}>
                            <stat.icon size={24} />
                        </div>
                        <div style={{ overflow: 'hidden', flex: 1 }}>
                            <p style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', fontWeight: 'var(--weight-medium)', textTransform: 'uppercase' }}>{stat.label}</p>
                            <p style={{
                                fontSize: 'var(--text-4)',
                                fontWeight: 'var(--weight-semibold)',
                                marginTop: 'var(--space-1)',
                                whiteSpace: 'normal',
                                wordBreak: 'break-word',
                                lineHeight: 'var(--leading-tight)'
                            }} title={stat.value}>{stat.value}</p>
                        </div>
                    </motion.div>
                ))}
            </div>

            <div className="dash-card-grid" style={{ display: 'grid', gap: 'var(--space-8)', minWidth: 0 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-8)', minWidth: 0 }}>
                    {hasObjectBackend && (
                        <div className="glass" style={{ padding: 'var(--space-8)' }}>
                            <h3 style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-7)' }}>{t('dashboard.storagePool.title')}</h3>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-8)' }}>
                            {systemStats ? (() => {
                                const pools = [...systemStats.storage.pools].sort((a, b) => a.path.localeCompare(b.path));
                                const groups: { [key: string]: any[] } = {};
                                pools.forEach(p => {
                                    if (!groups[p.group]) groups[p.group] = [];
                                    groups[p.group].push(p);
                                });

                                const groupElements = Object.entries(groups).map(([groupName, groupPools], groupIdx) => (
                                    <div key={groupIdx} className="glass" style={{
                                        padding: 'var(--space-6)',
                                        borderRadius: 'var(--radius-3)',
                                    }}>
                                        <div style={{
                                            fontSize: 'var(--text-2)',
                                            color: 'var(--accent-primary)',
                                            fontWeight: 'var(--weight-bold)',
                                            textTransform: 'uppercase',
                                            marginBottom: 'var(--space-5)',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 'var(--space-3)'
                                        }}>
                                            <Database size={12} />
                                            {t('dashboard.storagePool.mirrorGroup', { name: groupName })}
                                        </div>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
                                            {groupPools.map((pool, i) => {
                                                const usagePercent = Math.round((pool.used_bytes / pool.total_bytes) * 100) || 0;
                                                const isFastest = systemStats.storage.pools[0]?.path === pool.path;
                                                const perf = pool.performance;

                                                return (
                                                    <div key={i}>
                                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-4)', alignItems: 'flex-end', gap: 'var(--space-5)', flexWrap: 'wrap' }}>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', minWidth: 0, flex: 1 }}>
                                                                <div
                                                                    title={pool.path}
                                                                    className="ui-text-ellipsis"
                                                                    style={{
                                                                        fontSize: 'var(--text-3)',
                                                                        fontWeight: 'var(--weight-medium)',
                                                                        minWidth: 0,
                                                                    }}
                                                                >
                                                                    {pool.path}
                                                                </div>
                                                                {isFastest && (
                                                                    <div style={{
                                                                        display: 'flex',
                                                                        alignItems: 'center',
                                                                        gap: 'var(--space-2)',
                                                                        background: 'var(--warning-soft)',
                                                                        color: 'var(--warning)',
                                                                        padding: 'var(--space-1) var(--space-3)',
                                                                        borderRadius: 'var(--radius-1)',
                                                                        fontSize: 'var(--text-1)',
                                                                        fontWeight: 'var(--weight-bold)',
                                                                        textTransform: 'uppercase',
                                                                        border: '1px solid var(--warning-border)'
                                                                    }}>
                                                                        <Zap size={10} fill="var(--warning)" />
                                                                        {t('dashboard.storagePool.fastest')}
                                                                    </div>
                                                                )}
                                                            </div>
                                                            <div style={{ textAlign: 'right', flexShrink: 0 }}>
                                                                <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}>{usagePercent}%</div>
                                                                <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                                                                    {formatBytes(pool.used_bytes)} / {formatBytes(pool.total_bytes)}
                                                                </div>
                                                            </div>
                                                        </div>
                                                        <div style={{ height: '6px', background: 'var(--surface-hover)', borderRadius: 'var(--radius-1)', overflow: 'hidden', marginBottom: 'var(--space-5)' }}>
                                                            <motion.div
                                                                initial={{ width: 0 }}
                                                                animate={{ width: `${usagePercent}%` }}
                                                                transition={{ type: 'spring', stiffness: 50, damping: 15 }}
                                                                style={{
                                                                    height: '100%',
                                                                    background: usagePercent > 90 ? 'var(--danger-solid)' : usagePercent > 70 ? 'var(--warning-solid)' : 'var(--accent-primary)',
                                                                    borderRadius: 'var(--radius-1)'
                                                                }}
                                                            />
                                                        </div>

                                                        {perf && (
                                                            <div style={{
                                                                display: 'grid',
                                                                gridTemplateColumns: 'repeat(2, 1fr)',
                                                                gap: 'var(--space-4)',
                                                                background: 'var(--surface-color)',
                                                                padding: 'var(--space-4)',
                                                                borderRadius: 'var(--radius-2)',
                                                                border: '1px solid var(--border-color)'
                                                            }}>
                                                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                                    <span style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{t('dashboard.storagePool.seqRead')}</span>
                                                                    <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)' }}>
                                                                        {perf.seq_read_mbps.toFixed(1)} <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-normal)' }}>MiB/s</span>
                                                                    </span>
                                                                </div>
                                                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                                    <span style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{t('dashboard.storagePool.seqWrite')}</span>
                                                                    <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)' }}>
                                                                        {perf.seq_write_mbps.toFixed(1)} <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-normal)' }}>MiB/s</span>
                                                                    </span>
                                                                </div>
                                                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                                    <span style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{t('dashboard.storagePool.randomIops')}</span>
                                                                    <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)' }}>
                                                                        {Math.round(perf.rand_read_iops)} <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-normal)' }}>IOPS</span>
                                                                    </span>
                                                                </div>
                                                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                                    <span style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{t('dashboard.storagePool.latency')}</span>
                                                                    <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)' }}>
                                                                        {perf.latency_us} <span style={{ fontSize: 'var(--text-1)', fontWeight: 'var(--weight-normal)' }}>μs</span>
                                                                    </span>
                                                                </div>
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                ));

                                return (
                                    <>
                                        {groupElements}
                                        {fuseMetrics?.fusePerf && (
                                            <div style={{
                                                marginTop: 'var(--space-8)',
                                                padding: 'var(--space-6)',
                                                paddingTop: 'var(--space-9)',
                                                background: 'var(--info-soft)',
                                                borderRadius: 'var(--radius-3)',
                                                border: '1px solid var(--info-border)',
                                                position: 'relative',
                                                overflow: 'hidden'
                                            }}>
                                                <div style={{
                                                    position: 'absolute',
                                                    top: 0,
                                                    left: 0,
                                                    padding: 'var(--space-2) var(--space-5)',
                                                    background: 'var(--accent-solid)',
                                                    color: 'var(--text-on-accent)',
                                                    fontSize: 'var(--text-1)',
                                                    fontWeight: 'var(--weight-bold)',
                                                    textTransform: 'uppercase',
                                                    borderBottomRightRadius: 'var(--radius-2)',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: 'var(--space-3)'
                                                }}>
                                                    <Activity size={12} />
                                                    {t('dashboard.storagePool.fusePerformance')}
                                                </div>

                                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-6)' }}>
                                                    <div>
                                                        <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', marginBottom: 'var(--space-2)' }}>{t('dashboard.storagePool.seqRead')}</div>
                                                        <div style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>
                                                            {fuseMetrics.fusePerf.seq_read_mbps.toFixed(1)} <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-normal)' }}>MiB/s</span>
                                                        </div>
                                                        <div style={{ fontSize: 'var(--text-2)', color: 'var(--danger)', marginTop: 'var(--space-2)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                            <Zap size={10} style={{ transform: 'rotate(180deg)', color: 'var(--danger)' }} />
                                                            {t('dashboard.storagePool.fuseOverhead')}: {fuseMetrics.overheadRead.toFixed(1)}%
                                                        </div>
                                                    </div>
                                                    <div>
                                                        <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', marginBottom: 'var(--space-2)' }}>{t('dashboard.storagePool.seqWrite')}</div>
                                                        <div style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-bold)', color: 'var(--text-primary)' }}>
                                                            {fuseMetrics.fusePerf.seq_write_mbps.toFixed(1)} <span style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-normal)' }}>MiB/s</span>
                                                        </div>
                                                        <div style={{ fontSize: 'var(--text-2)', color: 'var(--danger)', marginTop: 'var(--space-2)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                                            <Zap size={10} style={{ transform: 'rotate(180deg)', color: 'var(--danger)' }} />
                                                            {t('dashboard.storagePool.fuseOverhead')}: {fuseMetrics.overheadWrite.toFixed(1)}%
                                                        </div>
                                                    </div>
                                                </div>

                                                <div style={{
                                                    marginTop: 'var(--space-5)',
                                                    paddingTop: 'var(--space-5)',
                                                    borderTop: '1px solid var(--border-color)',
                                                    fontSize: 'var(--text-2)',
                                                    color: 'var(--text-muted)',
                                                    display: 'flex',
                                                    justifyContent: 'space-between'
                                                }}>
                                                    <span>{t('dashboard.storagePool.rawPerformance')}</span>
                                                    <span style={{ fontWeight: 'var(--weight-semibold)' }}>{fuseMetrics.rawMaxRead.toFixed(1)} / {fuseMetrics.rawMaxWrite.toFixed(1)} MiB/s</span>
                                                </div>
                                            </div>
                                        )}
                                    </>
                                );
                            })() : (
                                <p style={{ color: 'var(--text-muted)' }}>{t('dashboard.storagePool.loading')}</p>
                            )}
                        </div>
                    </div>
                )}

                    <BenchmarkCard
                        items={startupBenchmarkItems}
                        overallLabel={startupBenchmarkOverallLabel}
                        completedCount={startupBenchmarkCompleted}
                    />

                    {isAdmin && (
                        <div className="glass" style={{ padding: 'var(--space-8)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-6)', flexWrap: 'wrap', gap: 'var(--space-4)' }}>
                                <h3 style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)' }}>{t('dashboard.queueMonitor.title')}</h3>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                                    {queueStatus?.chat_priority_active && (
                                        <span style={{ fontSize: 'var(--text-2)', background: 'var(--accent-secondary-soft)', color: 'var(--accent-secondary)', padding: 'var(--space-1) var(--space-4)', borderRadius: 'var(--radius-2)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                            <Zap size={11} />
                                            {t('dashboard.queueMonitor.chatPriority')}
                                        </span>
                                    )}
                                    <span style={{ fontSize: 'var(--text-2)', background: 'var(--accent-solid)', color: 'var(--text-on-accent)', padding: 'var(--space-1) var(--space-4)', borderRadius: 'var(--radius-2)' }}>
                                        {t('dashboard.queueMonitor.activeCount', {
                                            count: (queueStatus?.queues || []).reduce((sum, q) => sum + q.pending + q.deferred + q.running, 0),
                                        })}
                                    </span>
                                </div>
                            </div>

                            {(queueStatus?.queues?.length || 0) === 0 ? (
                                <p style={{ textAlign: 'center', padding: 'var(--space-7)', color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>
                                    {t('dashboard.queueMonitor.noTasks')}
                                </p>
                            ) : (
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 'var(--space-5)', alignItems: 'start' }}>
                                    {(queueStatus?.queues || []).map((q) => {
                                        const key = q.queue.replace(/^tasks:/, '');
                                        const running = (queueStatus?.running || []).filter((task) => task.queue === q.queue);
                                        const pending = (queueStatus?.next_pending || []).filter((task) => task.queue === q.queue);
                                        const failed = (queueStatus?.failed || []).filter((task) => task.queue === q.queue).slice(0, 3);
                                        const workers = new Set(running.map((task) => task.claimed_by).filter(Boolean));
                                        const mySlots = (queueStatus?.slots || []).filter((slot) => workers.has(slot.holder));
                                        const activeSlot = mySlots.find((slot) => !slot.yielded);
                                        const pausedSlot = mySlots.find((slot) => slot.yielded);
                                        const otherHoldsGpu = (queueStatus?.slots || []).some((slot) => !workers.has(slot.holder));
                                        const isModelQueue = !INTERNAL_QUEUES.includes(key);
                                        let state: QueueRunState;
                                        if (running.length > 0) {
                                            if (activeSlot || !isModelQueue) state = 'running';
                                            else if (pausedSlot) state = 'paused';
                                            else if (otherHoldsGpu || queueStatus?.chat_priority_active) state = 'waitingGpu';
                                            else state = 'running';
                                        } else if (q.pending + q.deferred > 0) {
                                            state = 'queued';
                                        } else {
                                            state = 'idle';
                                        }
                                        const stateColor = QUEUE_STATE_COLORS[state];
                                        return (
                                            <div
                                                key={q.queue}
                                                style={{
                                                    padding: 'var(--space-5)',
                                                    /* The run state is said by the border and by the chip
                                                       inside; the card does not also take the wash as a
                                                       fill. Same call as the topology nodes above, and
                                                       here it is also what the muted figures inside need:
                                                       on `--success-soft` in dark they measured 3.30:1,
                                                       and `--text-secondary` would still only reach 4.44. */
                                                    background: 'var(--surface-color)',
                                                    border: `1px solid ${state === 'running' ? 'var(--success-border)' : state === 'paused' || state === 'waitingGpu' ? 'var(--warning-border)' : 'var(--border-color)'}`,
                                                    borderRadius: 'var(--radius-3)',
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    gap: 'var(--space-4)',
                                                }}
                                            >
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                                                    <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)' }}>
                                                        {t(`dashboard.queueMonitor.queueNames.${key}`, key)}
                                                    </div>
                                                    <span style={{ fontSize: 'var(--text-1)', display: 'flex', alignItems: 'center', gap: 'var(--space-2)', color: stateColor, fontWeight: 'var(--weight-semibold)' }}>
                                                        <span style={{
                                                            width: '6px', height: '6px', borderRadius: '50%', background: stateColor,
                                                            animation: state === 'running' ? 'pulse 1.5s infinite' : undefined,
                                                            display: 'inline-block',
                                                        }}></span>
                                                        {t(`dashboard.queueMonitor.state.${state}`)}
                                                    </span>
                                                </div>

                                                {mySlots.length > 0 && (
                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                                                        {mySlots.map((slot) => (
                                                            <div key={slot.holder} style={{ fontSize: 'var(--text-1)', color: slot.yielded ? 'var(--warning)' : 'var(--text-muted)', display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', alignItems: 'center' }}>
                                                                <span style={{
                                                                    padding: 'var(--space-1) var(--space-3)', borderRadius: 'var(--radius-2)', fontWeight: 'var(--weight-semibold)',
                                                                    background: slot.yielded ? 'var(--warning-soft)' : 'var(--success-soft)',
                                                                    color: slot.yielded ? 'var(--warning)' : 'var(--success)',
                                                                }}>
                                                                    {slot.group}
                                                                </span>
                                                                {slot.yielded && <span>{t('dashboard.queueMonitor.pausedForChat')}</span>}
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}

                                                <div style={{ display: 'flex', gap: 'var(--space-4)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', flexWrap: 'wrap' }}>
                                                    <span>{t('dashboard.queueMonitor.pendingShort')}: <span style={{ color: 'var(--warning)', fontWeight: 'var(--weight-semibold)' }}>{q.pending + q.deferred}</span></span>
                                                    <span>{t('dashboard.queueMonitor.runningShort')}: <span style={{ color: 'var(--success)', fontWeight: 'var(--weight-semibold)' }}>{q.running}</span></span>
                                                    {(q.waiting || 0) > 0 && (
                                                        <span>{t('dashboard.queueMonitor.waitingChildren')}: <span style={{ color: 'var(--info)', fontWeight: 'var(--weight-semibold)' }}>{q.waiting}</span></span>
                                                    )}
                                                    {q.failed > 0 && (
                                                        <span>{t('dashboard.queueMonitor.failedShort')}: <span style={{ color: 'var(--danger)', fontWeight: 'var(--weight-semibold)' }}>{q.failed}</span></span>
                                                    )}
                                                    {q.oldest_pending_seconds !== null && q.oldest_pending_seconds !== undefined && (q.pending + q.deferred) > 0 && (
                                                        <span>{t('dashboard.queueMonitor.oldestWait')}: {formatQueueDuration(q.oldest_pending_seconds)}</span>
                                                    )}
                                                </div>

                                                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', maxHeight: '220px', overflowY: 'auto', paddingRight: 'var(--space-1)' }}>
                                                    <AnimatePresence initial={false}>
                                                        {running.map((task) => (
                                                            <motion.div
                                                                key={task.id}
                                                                layout
                                                                initial={{ opacity: 0, scale: 0.97 }}
                                                                animate={{ opacity: 1, scale: 1 }}
                                                                exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.15 } }}
                                                                style={{ padding: 'var(--space-3) var(--space-4)', background: 'var(--success-soft)', border: '1px solid var(--success-border)', borderRadius: 'var(--radius-2)' }}
                                                            >
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', minWidth: 0 }}>
                                                                    <span style={{ width: '5px', height: '5px', borderRadius: '50%', background: 'var(--success-solid)', animation: 'pulse 1.5s infinite', flexShrink: 0 }}></span>
                                                                    <span title={queueTaskTarget(task.payload)} className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', flex: 1 }}>
                                                                        {queueTaskTarget(task.payload)}
                                                                    </span>
                                                                    {/* secondary, not muted: this row keeps its
                                                                        --success-soft wash (it is what separates a
                                                                        running task from a pending one), and muted
                                                                        on that wash measures 4.12:1 in dark. */}
                                                                    <span style={{ fontSize: 'var(--text-1)', color: 'var(--text-secondary)', flexShrink: 0 }}>
                                                                        {formatQueueDuration(task.running_seconds)}
                                                                        {(task.attempts || 0) > 1 ? ` · ${t('dashboard.queueMonitor.attempt', { count: task.attempts })}` : ''}
                                                                    </span>
                                                                </div>
                                                            </motion.div>
                                                        ))}
                                                        {pending.map((task) => (
                                                            <motion.div
                                                                key={task.id}
                                                                layout
                                                                initial={{ opacity: 0 }}
                                                                animate={{ opacity: 1 }}
                                                                exit={{ opacity: 0, transition: { duration: 0.15 } }}
                                                                style={{ padding: 'var(--space-3) var(--space-4)', background: 'var(--surface-color)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-2)', opacity: 0.7 }}
                                                            >
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', minWidth: 0 }}>
                                                                    <span style={{ width: '4px', height: '4px', borderRadius: '50%', background: 'var(--warning-solid)', flexShrink: 0 }}></span>
                                                                    <span title={queueTaskTarget(task.payload)} className="ui-text-ellipsis" style={{ fontSize: 'var(--text-1)', color: 'var(--text-muted)' }}>
                                                                        {queueTaskTarget(task.payload)}
                                                                    </span>
                                                                </div>
                                                            </motion.div>
                                                        ))}
                                                    </AnimatePresence>
                                                    {failed.map((task) => (
                                                        <div key={task.id} style={{ padding: 'var(--space-3) var(--space-4)', background: 'var(--danger-soft)', border: '1px solid var(--danger-border)', borderRadius: 'var(--radius-2)' }}>
                                                            <div title={queueTaskTarget(task.payload)} className="ui-text-ellipsis" style={{ fontSize: 'var(--text-1)' }}>
                                                                {queueTaskTarget(task.payload)}
                                                            </div>
                                                            {task.last_error && (
                                                                <div title={task.last_error} className="ui-text-ellipsis" style={{ fontSize: 'var(--text-1)', color: 'var(--danger)', marginTop: 'var(--space-1)' }}>
                                                                    {task.last_error}
                                                                </div>
                                                            )}
                                                        </div>
                                                    ))}
                                                    {running.length === 0 && pending.length === 0 && failed.length === 0 && (
                                                        <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textAlign: 'center', padding: 'var(--space-4) 0' }}>
                                                            {t('dashboard.queueMonitor.emptyQueue')}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-8)', minWidth: 0 }}>
                    <div className="glass" style={{ padding: 'var(--space-8)' }}>
                        <h3 style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-6)' }}>{t('dashboard.overview.title')}</h3>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 'var(--space-6)' }}>
                            <div style={{ borderRight: '1px solid var(--border-color)', paddingRight: 'var(--space-5)' }}>
                                <div style={{ marginBottom: 'var(--space-6)' }}>
                                    <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                        <Server size={12} /> {t('dashboard.overview.os')}
                                    </div>
                                    <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', marginTop: 'var(--space-2)' }}>{systemStats?.system.os || '...'}</div>
                                </div>
                                <div style={{ marginBottom: 'var(--space-6)' }}>
                                    <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                        <Activity size={12} /> {t('dashboard.overview.uptime')}
                                    </div>
                                    <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', marginTop: 'var(--space-2)' }}>{formatUptime(systemStats?.system.uptime_seconds)}</div>
                                </div>
                                <div>
                                    <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                        <HardDrive size={12} /> {t('dashboard.overview.mountPoint')}
                                    </div>
                                    <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-medium)', marginTop: 'var(--space-2)', overflow: 'hidden', textOverflow: 'ellipsis' }}><code>{systemStats?.config.mount_point || '...'}</code></div>
                                </div>
                            </div>
                            <div style={{ paddingLeft: 'var(--space-2)' }}>
                                <div style={{ marginBottom: 'var(--space-6)' }}>
                                    <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                        <Cpu size={12} /> {t('dashboard.overview.cpu')}
                                    </div>
                                    <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', marginTop: 'var(--space-2)', whiteSpace: 'normal', wordBreak: 'break-word' }} title={systemStats?.cpu.model}>
                                        {systemStats?.cpu.model || '...'}
                                    </div>
                                </div>
                                <div style={{ marginBottom: 'var(--space-6)' }}>
                                    <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                        <Shield size={12} /> {t('dashboard.overview.ramTotal')}
                                    </div>
                                    <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', marginTop: 'var(--space-2)' }}>{systemStats ? formatBytes(systemStats.memory.total_bytes) : '...'}</div>
                                </div>
                                <div>
                                    <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                                        <Database size={12} /> {t('dashboard.overview.coreDb')}
                                    </div>
                                    <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', marginTop: 'var(--space-2)' }}>{systemStats?.config?.db_type.toUpperCase() || '...'}</div>
                                </div>
                            </div>
                        </div>
                        <div style={{ marginTop: 'var(--space-7)', paddingTop: 'var(--space-6)', borderTop: '1px solid var(--border-color)' }}>
                            <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 'var(--space-4)' }}>{t('dashboard.overview.ragModels')}</div>
                            <div style={{ padding: 'var(--space-4)', background: 'var(--surface-color)', borderRadius: 'var(--radius-2)', border: '1px solid var(--border-color)', fontSize: 'var(--text-2)' }}>
                                <div><span style={{ color: 'var(--warning)', fontWeight: 'var(--weight-semibold)' }}>{t('dashboard.overview.chat')}:</span> {describeRuntime(status?.models?.chat)}</div>
                                <div style={{ marginTop: 'var(--space-2)' }}>
                                    <span style={{ color: 'var(--warning)', fontWeight: 'var(--weight-semibold)' }}>{t('dashboard.overview.captionModels', 'RAG index')}:</span>{' '}
                                    {Array.isArray(status?.models?.caption?.selected) && status.models.caption.selected.length > 0
                                        ? status.models.caption.selected.map((row: { model: string; provider: string }) => `${row.model} (${row.provider})`).join(', ')
                                        : describeRuntime(status?.models?.caption)}
                                </div>
                                <div style={{ marginTop: 'var(--space-2)' }}><span style={{ color: 'var(--accent-primary)', fontWeight: 'var(--weight-semibold)' }}>{t('dashboard.overview.embed')}:</span> {describeRuntime(status?.models?.embedding)}</div>
                                <div style={{ marginTop: 'var(--space-2)' }}><span style={{ color: 'var(--success)', fontWeight: 'var(--weight-semibold)' }}>{t('dashboard.overview.ocr')}:</span> {describeOcr(aiWorkerOcrStatus || status?.models?.ocr)}</div>
                                {/* The rose these labels used is --danger; here it only tells the
                                    row apart from the four above it, it does not report a fault. */}
                                <div style={{ marginTop: 'var(--space-2)' }}><span style={{ color: 'var(--danger)', fontWeight: 'var(--weight-semibold)' }}>{t('dashboard.overview.face')}:</span> {describeFace(aiWorkerFaceStatus)}</div>
                            </div>
                        </div>
                    </div>

                    {showLegacyBenchmarks && (
                    <div className="glass" style={{ padding: 'var(--space-8)', display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 'var(--space-5)', flexWrap: 'wrap' }}>
                            <h3 style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                <Activity size={16} />
                                {t('dashboard.benchmarks.title')}
                            </h3>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                                <span style={{
                                    fontSize: 'var(--text-2)',
                                    background: 'var(--surface-hover)',
                                    color: 'var(--text-secondary)',
                                    padding: 'var(--space-1) var(--space-4)',
                                    borderRadius: 'var(--radius-2)',
                                    border: '1px solid var(--border-color)',
                                }}>
                                    {startupBenchmarkOverallLabel}
                                </span>
                                <span style={{
                                    fontSize: 'var(--text-2)',
                                    background: 'var(--accent-solid)',
                                    color: 'var(--text-on-accent)',
                                    padding: 'var(--space-1) var(--space-4)',
                                    borderRadius: 'var(--radius-2)'
                                }}>
                                    {startupBenchmarkCompleted}/{startupBenchmarkItems.length || 0}
                                </span>
                            </div>
                        </div>
                        <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)', lineHeight: 'var(--leading-normal)' }}>
                            {t('dashboard.benchmarks.subtitle')}
                        </p>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            {startupBenchmarkItems.length > 0 ? startupBenchmarkItems.map((item, idx) => {
                                const palette = getServicePalette(getBenchmarkState(item));
                                const benchmarkPerformance = describeBenchmarkPerformance(item);
                                return (
                                    <motion.div
                                        key={item.key}
                                        initial={{ opacity: 0, y: 8 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{ duration: 0.22, delay: idx * 0.03 }}
                                        style={{
                                            padding: 'var(--space-5)',
                                            borderRadius: 'var(--radius-3)',
                                            background: 'var(--surface-color)',
                                            border: `1px solid ${palette.border}`,
                                        }}
                                    >
                                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 'var(--space-5)' }}>
                                            <div style={{ minWidth: 0, flex: 1 }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                                                    <span style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)', lineHeight: 'var(--leading-tight)' }}>
                                                        {describeBenchmarkLabel(item)}
                                                    </span>
                                                    {!item.enabled && (
                                                        <span style={{
                                                            fontSize: 'var(--text-1)',
                                                            fontWeight: 'var(--weight-bold)',
                                                            letterSpacing: '0.04em',
                                                            color: 'var(--text-secondary)',
                                                            background: 'var(--surface-active)',
                                                            border: '1px solid var(--border-strong)',
                                                            borderRadius: 'var(--radius-pill)',
                                                            padding: 'var(--space-1) var(--space-3)',
                                                        }}>
                                                            {t('dashboard.benchmarks.disabled')}
                                                        </span>
                                                    )}
                                                </div>
                                                {item.detail && (
                                                    <div style={{
                                                        fontSize: 'var(--text-2)',
                                                        color: 'var(--text-muted)',
                                                        marginTop: 'var(--space-2)',
                                                        lineHeight: 'var(--leading-normal)',
                                                        wordBreak: 'break-word',
                                                    }}>
                                                        {item.detail}
                                                    </div>
                                                )}
                                                {item.error && (
                                                    <div style={{
                                                        fontSize: 'var(--text-2)',
                                                        color: 'var(--danger)',
                                                        marginTop: 'var(--space-2)',
                                                        lineHeight: 'var(--leading-normal)',
                                                        wordBreak: 'break-word',
                                                    }}>
                                                        {item.error}
                                                    </div>
                                                )}
                                            </div>
                                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 'var(--space-4)', flexShrink: 0 }}>
                                                <span style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: 'var(--space-3)',
                                                    padding: 'var(--space-2) var(--space-4)',
                                                    borderRadius: 'var(--radius-pill)',
                                                    background: palette.background,
                                                    border: `1px solid ${palette.border}`,
                                                    color: palette.accent,
                                                    fontSize: 'var(--text-2)',
                                                    fontWeight: 'var(--weight-bold)',
                                                    whiteSpace: 'nowrap',
                                                }}>
                                                    <span style={{
                                                        width: '7px',
                                                        height: '7px',
                                                        borderRadius: 'var(--radius-pill)',
                                                        background: palette.accent,
                                                    }} />
                                                    {describeBenchmarkStatus(item)}
                                                </span>
                                                <div style={{ display: 'flex', gap: 'var(--space-3)', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                                    {typeof item.duration_ms === 'number' && (
                                                        <span style={{
                                                            fontSize: 'var(--text-1)',
                                                            fontWeight: 'var(--weight-bold)',
                                                            letterSpacing: '0.04em',
                                                            color: 'var(--text-secondary)',
                                                            background: 'var(--surface-hover)',
                                                            border: '1px solid var(--border-color)',
                                                            borderRadius: 'var(--radius-pill)',
                                                            padding: 'var(--space-2) var(--space-4)',
                                                            whiteSpace: 'nowrap',
                                                        }}>
                                                            {formatBenchmarkDuration(item.duration_ms)}
                                                        </span>
                                                    )}
                                                    {typeof item.metric_value === 'number' && item.metric_label && (
                                                        <span style={{
                                                            fontSize: 'var(--text-1)',
                                                            fontWeight: 'var(--weight-bold)',
                                                            letterSpacing: '0.04em',
                                                            color: 'var(--text-secondary)',
                                                            background: 'var(--surface-hover)',
                                                            border: '1px solid var(--border-color)',
                                                            borderRadius: 'var(--radius-pill)',
                                                            padding: 'var(--space-2) var(--space-4)',
                                                            whiteSpace: 'nowrap',
                                                        }}>
                                                            {item.metric_value.toFixed(1)} {item.metric_label}
                                                        </span>
                                                    )}
                                                </div>
                                                {benchmarkPerformance && (
                                                    <div style={{
                                                        display: 'flex',
                                                        justifyContent: 'flex-end',
                                                        marginTop: 'var(--space-4)',
                                                    }}>
                                                        <div style={{
                                                            display: 'grid',
                                                            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                                                            gap: 'var(--space-2)',
                                                            width: '160px',
                                                        }}>
                                                            {BENCHMARK_PERFORMANCE_COLORS.map((color, tierIdx) => {
                                                                const active = benchmarkPerformance.score === tierIdx;
                                                                return (
                                                                    <span
                                                                        key={tierIdx}
                                                                        aria-hidden="true"
                                                                        style={{
                                                                            height: '8px',
                                                                            borderRadius: tierIdx === 0
                                                                                ? 'var(--radius-pill) 0 0 var(--radius-pill)'
                                                                                : tierIdx === BENCHMARK_PERFORMANCE_COLORS.length - 1
                                                                                    ? '0 var(--radius-pill) var(--radius-pill) 0'
                                                                                    : '0',
                                                                            background: active
                                                                                ? color
                                                                                : 'var(--surface-active)',
                                                                            // color-mix, not `${color}33`: the ramp is a token
                                                                            // now, and a hex suffix on `var(--perf-n)` is not
                                                                            // a colour.
                                                                            boxShadow: active
                                                                                ? `0 0 0 1px color-mix(in srgb, ${color} 20%, transparent), 0 0 10px color-mix(in srgb, ${color} 13%, transparent)`
                                                                                : 'none',
                                                                        }}
                                                                    />
                                                                );
                                                            })}
                                                        </div>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </motion.div>
                                );
                            }) : (
                                <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('dashboard.benchmarks.empty')}</p>
                            )}
                        </div>
                    </div>
                    )}

                    <div className="glass" style={{ padding: 'var(--space-8)', display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <h3 style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                <Globe size={16} />
                                {t('dashboard.published.title')}
                            </h3>
                            <span style={{
                                fontSize: 'var(--text-2)',
                                background: 'var(--accent-solid)',
                                color: 'var(--text-on-accent)',
                                padding: 'var(--space-1) var(--space-4)',
                                borderRadius: 'var(--radius-2)'
                            }}>
                                {t('dashboard.published.count', { count: publishedPages.length })}
                            </span>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', maxHeight: '300px', overflowY: 'auto', paddingRight: 'var(--space-2)' }}>
                            {config?.allow_publishing === false && (
                                <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('dashboard.published.disabled', 'Publishing is disabled')}</p>
                            )}
                            {config?.allow_publishing !== false && publishedPagesLoading && publishedPages.length === 0 && (
                                <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('dashboard.published.loading')}</p>
                            )}
                            {config?.allow_publishing !== false && !publishedPagesLoading && publishedPages.length === 0 && (
                                <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('dashboard.published.empty')}</p>
                            )}
                            {config?.allow_publishing !== false && publishedPagesError && publishedPages.length === 0 && (
                                <p style={{ color: 'var(--danger)', fontSize: 'var(--text-2)' }}>{publishedPagesError}</p>
                            )}
                            {config?.allow_publishing !== false && publishedPages.map((p) => {
                                const url = publishedPagePath(p.slug);
                                return (
                                    <div key={p.slug} style={{
                                        display: 'grid',
                                        gridTemplateColumns: '1fr auto',
                                        alignItems: 'center',
                                        padding: 'var(--space-4) var(--space-5)',
                                        borderRadius: 'var(--radius-2)',
                                        background: 'var(--surface-color)',
                                        border: '1px solid var(--border-color)',
                                        gap: 'var(--space-4)'
                                    }}>
                                        <div style={{ minWidth: 0 }}>
                                            <div className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', fontFamily: '"JetBrains Mono", monospace' }}>
                                                {(p.slug || '').substring(0, 10).toUpperCase()}
                                            </div>
                                            {(p.has_password || p.expires_at) && (
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginTop: 'var(--space-2)' }}>
                                                    {p.has_password && (
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-1)', background: 'var(--accent-soft)', color: 'var(--accent-primary)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)' }}>
                                                            <LockIcon size={10} />
                                                        </span>
                                                    )}
                                                    {p.expires_at && (
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-1)', background: 'var(--surface-active)', color: 'var(--text-secondary)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)' }}>
                                                            <Calendar size={10} />
                                                            {new Date(p.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                                            <a
                                                href={url}
                                                target="_blank"
                                                rel="noreferrer"
                                                className="ui-pill-action"
                                                title={t('dashboard.published.open')}
                                            >
                                                <ExternalLink size={12} />
                                            </a>
                                            <button
                                                onClick={() => void copyPublishedUrl(p.slug)}
                                                className={`ui-pill-action${copiedSlug === p.slug ? ' is-done' : ''}`}
                                                title={t('dashboard.published.copy')}
                                            >
                                                {copiedSlug === p.slug ? <Check size={12} /> : <Copy size={12} />}
                                            </button>
                                            <button
                                                onClick={() => setPublishToDelete(p.slug)}
                                                className="ui-pill-action ui-pill-action--danger"
                                                title={t('common.delete') || 'Delete'}
                                            >
                                                <Trash2 size={12} />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    <div className="glass" style={{ padding: 'var(--space-8)', display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <h3 style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                                <Globe size={16} />
                                {t('dashboard.shares.title', 'Shared Links')}
                            </h3>
                            <span style={{
                                fontSize: 'var(--text-2)',
                                background: 'var(--accent-solid)',
                                color: 'var(--text-on-accent)',
                                padding: 'var(--space-1) var(--space-4)',
                                borderRadius: 'var(--radius-2)'
                            }}>
                                {t('dashboard.shares.count', { count: shares.length })}
                            </span>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', maxHeight: '300px', overflowY: 'auto', paddingRight: 'var(--space-2)' }}>
                            {config?.allow_sharing === false && (
                                <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('dashboard.shares.disabled', 'Sharing is disabled')}</p>
                            )}
                            {config?.allow_sharing !== false && sharesLoading && shares.length === 0 && (
                                <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('dashboard.shares.loading', 'Loading...')}</p>
                            )}
                            {config?.allow_sharing !== false && !sharesLoading && shares.length === 0 && (
                                <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('dashboard.shares.empty', 'No shared links')}</p>
                            )}
                            {config?.allow_sharing !== false && sharesError && shares.length === 0 && (
                                <p style={{ color: 'var(--danger)', fontSize: 'var(--text-2)' }}>{sharesError}</p>
                            )}
                            {config?.allow_sharing !== false && shares.map((s) => {
                                const shortToken = (s.token || '').substring(0, 10).toUpperCase();
                                return (
                                    <div key={s.token} style={{
                                        display: 'grid',
                                        gridTemplateColumns: '1fr auto',
                                        alignItems: 'center',
                                        padding: 'var(--space-4) var(--space-5)',
                                        borderRadius: 'var(--radius-2)',
                                        background: 'var(--surface-color)',
                                        border: '1px solid var(--border-color)',
                                        gap: 'var(--space-4)'
                                    }}>
                                        <div style={{ minWidth: 0 }}>
                                            <div className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-bold)', fontFamily: '"JetBrains Mono", monospace' }}>
                                                {shortToken}
                                            </div>
                                            <div className="ui-text-ellipsis" style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                                                {s.inode_name || `inode:${s.inode_id}`}
                                            </div>
                                            {(s.has_password || s.expires_at) && (
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)', marginTop: 'var(--space-2)' }}>
                                                    {s.has_password && (
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-1)', background: 'var(--accent-soft)', color: 'var(--accent-primary)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)' }}>
                                                            <LockIcon size={10} />
                                                        </span>
                                                    )}
                                                    {s.expires_at && (
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-1)', background: 'var(--surface-active)', color: 'var(--text-secondary)', fontSize: 'var(--text-1)', fontWeight: 'var(--weight-bold)' }}>
                                                            <Calendar size={10} />
                                                            {new Date(s.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                                            <a
                                                href={`/share/${s.token}`}
                                                target="_blank"
                                                rel="noreferrer"
                                                className="ui-pill-action"
                                                title={t('dashboard.shares.open', 'Open')}
                                            >
                                                <ExternalLink size={12} />
                                            </a>
                                            <button
                                                onClick={() => void copyShareUrl(s.token)}
                                                className={`ui-pill-action${copiedToken === s.token ? ' is-done' : ''}`}
                                                title={t('dashboard.shares.copy', 'Copy')}
                                            >
                                                {copiedToken === s.token ? <Check size={12} /> : <Copy size={12} />}
                                            </button>
                                            <button
                                                onClick={() => setShareToDelete(s.token)}
                                                className="ui-pill-action ui-pill-action--danger"
                                                title={t('common.delete') || 'Delete'}
                                            >
                                                <Trash2 size={12} />
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    <div className="glass" style={{ padding: 'var(--space-8)', display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 'var(--space-5)' }}>
                            <div>
                                <h3 style={{ fontSize: 'var(--text-4)', fontWeight: 'var(--weight-semibold)' }}>{t('dashboard.services.title')}</h3>
                            </div>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                            {renderTopologyNode(serviceTopologyRoot, 0)}
                        </div>
                    </div>
                </div>
            </div>

            <div style={{ padding: '0 0 var(--space-8) 0' }}>
                <StorageTreemap data={diskUsage} />
            </div>

            <PublishDeleteConfirmModal
                isOpen={!!publishToDelete}
                slug={publishToDelete || ''}
                onClose={() => setPublishToDelete(null)}
                onConfirm={async () => {
                    if (!publishToDelete) return;
                    try {
                        await apiClient.delete(api.page(publishToDelete));
                        setPublishedPages(prev => prev.filter(x => x.slug !== publishToDelete));
                    } finally {
                        setPublishToDelete(null);
                    }
                }}
            />
            <ShareDeleteConfirmModal
                isOpen={!!shareToDelete}
                token={shareToDelete || ''}
                onClose={() => setShareToDelete(null)}
                onConfirm={async () => {
                    if (!shareToDelete) return;
                    try {
                        await apiClient.delete(api.fs(`shares/${shareToDelete}`));
                        setShares(prev => prev.filter(x => x.token !== shareToDelete));
                    } finally {
                        setShareToDelete(null);
                    }
                }}
            />

            <style>
                {`
@keyframes pulse {
    0 % { opacity: 0.4; }
    50 % { opacity: 1; }
    100 % { opacity: 0.4; }
}
`}
            </style>
            <OverlayScrollbar targetRef={dashScrollRef} />
        </div>
    );
};

export default Dashboard;
