import React, { useEffect, useState } from 'react';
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
import axios from 'axios';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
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
    running: '#4ade80',
    paused: '#fbbf24',
    waitingGpu: '#fbbf24',
    queued: '#94a3b8',
    idle: '#64748b',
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
                accent: '#4ade80',
                background: 'rgba(74, 222, 128, 0.08)',
                border: 'rgba(74, 222, 128, 0.24)',
                glow: '0 0 0 1px rgba(74, 222, 128, 0.18), 0 12px 24px rgba(16, 185, 129, 0.08)',
            };
        case 'warning':
            return {
                accent: '#fbbf24',
                background: 'var(--warning-soft)',
                border: 'var(--warning-border)',
                glow: '0 0 0 1px rgba(251, 191, 36, 0.16), 0 12px 24px rgba(251, 191, 36, 0.06)',
            };
        case 'not_monitored':
            return {
                accent: '#94a3b8',
                background: 'var(--surface-hover)',
                border: 'var(--border-strong)',
                glow: 'none',
            };
        case 'not_configured':
            return {
                accent: '#94a3b8',
                background: 'var(--surface-active)',
                border: 'var(--border-strong)',
                glow: 'none',
            };
        case 'down':
        default:
            return {
                accent: '#f87171',
                background: 'var(--danger-soft)',
                border: 'var(--danger-border)',
                glow: '0 0 0 1px rgba(248, 113, 113, 0.16), 0 12px 24px rgba(248, 113, 113, 0.08)',
            };
    }
};

import StorageTreemap from './StorageTreemap';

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
}

const Dashboard: React.FC<{ onMenuClick?: () => void }> = ({ onMenuClick }) => {
    const { t } = useTranslation();
    const { config } = useConfig();
    const { user } = useUser();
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

    const isMobile = useIsMobile();
    const isAdmin = user?.is_admin === true;
    const hasObjectBackend = config?.has_object_backend !== false;
    const aiHardwareDevice = status?.models?.chat?.device || status?.models?.caption?.device || status?.models?.embedding?.device;

    const copyPublishedUrl = (slug: string) => {
        const url = `${window.location.origin}/pages/${slug}`;
        navigator.clipboard?.writeText(url);
        setCopiedSlug(slug);
        setTimeout(() => setCopiedSlug(null), 1500);
    };
    const copyShareUrl = (token: string) => {
        const url = `${window.location.origin}/share/${token}`;
        navigator.clipboard?.writeText(url);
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
                const resp = await axios.get('/api/fs/pages', { timeout: 3000 });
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
                const resp = await axios.get('/api/fs/shares', { timeout: 3000 });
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
                const res = await axios.get('/api/fs/tasks/status');
                setQueueStatus(res.data);
            } catch (e) {
                console.error('Failed to fetch initial queue status', e);
            }
        };
        fetchInitialStatus();

        console.log('Connecting to Task SSE...');
        const eventSource = new EventSource('/api/fs/tasks/events', { withCredentials: true });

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
                const resp = await axios.get('/api/fs/system/stats', { timeout: 2000 });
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
                const resp = await axios.get('/api/fs/ai/status', { timeout: 2000 });
                setStatus(resp.data);
                const ollama = resp.data.ollama || {};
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
                const resp = await axios.get('/api/fs/system/services', { timeout: 6000 });
                const services = Array.isArray(resp.data?.services) ? resp.data.services : [];
                setMonitoredServices(services);
            } catch (err) {
                console.error('Service health fetch failed:', err);
                setMonitoredServices(null);
            }

        };

        const fetchSystemStats = async () => {
            try {
                const resp = await axios.get('/api/fs/system/stats', { timeout: 2000 });
                setSystemStats(resp.data);
                setServiceStatus(prev => ({ ...prev, rust: true, rustError: undefined }));
            } catch (err) {
                console.error('Rust API status check failed:', err);
                setServiceStatus(prev => ({ ...prev, rust: false }));
            }

        };

        const fetchOfficeStatus = async () => {
            try {
                const officeResp = await axios.get('/api/fs/system/office-status', { timeout: 3000 });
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
                const diskResp = await axios.get('/api/fs/system/disk-usage', { timeout: 5000 });
                setDiskUsage(diskResp.data);
            } catch (e) {
                console.error('Disk usage fetch failed:', e);
            }
        };

        fetchInitialInfo();
        fetchVolatileStats();
        fetchHeavyStats();

        const volatileInterval = setInterval(fetchVolatileStats, 15000); // 15s for service status/RAM
        const heavyInterval = setInterval(fetchHeavyStats, 60000);     // 60s for disk tree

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

    const describeBenchmarkLabel = (key: string) => {
        switch (key) {
            case 'ollama':
                return t('dashboard.benchmarks.items.ollama');
            case 'rag_embedding':
                return t('dashboard.benchmarks.items.ragAiEmbedding');
            case 'yomitoku':
                return t('dashboard.benchmarks.items.yomitoku');
            case 'face_detection':
                return t('dashboard.benchmarks.items.faceDetection');
            case 'image_upscale':
                return t('dashboard.benchmarks.items.imageUpscale');
            case 'whisper':
                return t('dashboard.benchmarks.items.whisper');
            default:
                return key;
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

    const ollamaEndpoint = status?.ollama?.base_url || 'http://127.0.0.1:11434';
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
                detail: item.error || item.url,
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
                name: t('dashboard.services.ollama'),
                state: serviceStatus.ollama ? 'operational' : 'down',
                port: '11434',
                detail: ollamaEndpoint,
                chips: [ollamaVersionTag, ollamaLatencyTag].filter(Boolean) as string[],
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
        const iconColor = isRoot ? '#38bdf8' : palette.accent;

        return (
            <div key={node.key} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <motion.div
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.28 }}
                    style={{
                        padding: isRoot ? '18px 20px' : node.important ? '14px 15px' : '12px 14px',
                        borderRadius: isRoot ? '18px' : '14px',
                        border: isRoot ? '1px solid rgba(56, 189, 248, 0.28)' : `1px solid ${palette.border}`,
                        background: isRoot
                            ? 'linear-gradient(180deg, rgba(56, 189, 248, 0.12) 0%, var(--surface-color) 100%)'
                            : node.important
                                ? `${palette.background}`
                                : 'var(--surface-color)',
                        boxShadow: isRoot
                            ? '0 18px 40px rgba(14, 116, 144, 0.10)'
                            : node.important
                                ? palette.glow
                                : 'none',
                        opacity: node.state === 'not_monitored' ? 0.9 : 1,
                        marginLeft: depth > 0 ? '14px' : 0,
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '14px' }}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', minWidth: 0, flex: 1 }}>
                            <div style={{
                                color: iconColor,
                                fontSize: depth > 0 ? '15px' : '18px',
                                lineHeight: 1,
                                marginTop: depth > 0 ? '2px' : '0px',
                            }}>
                                {isRoot ? <Shield size={16} /> : node.dependency ? '┗' : '•'}
                            </div>
                            <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '8px',
                                    flexWrap: 'wrap',
                                    fontSize: depth > 0 ? '12px' : '13px',
                                    fontWeight: 700,
                                    lineHeight: 1.3,
                                }}>
                                    <span>{node.name}</span>
                                    {node.label && (
                                        <span style={{
                                            fontSize: '10px',
                                            fontWeight: 700,
                                            color: 'var(--text-secondary)',
                                            background: 'var(--surface-active)',
                                            border: '1px solid var(--border-strong)',
                                            borderRadius: '999px',
                                            padding: '3px 7px',
                                            letterSpacing: '0.04em',
                                        }}>
                                            {node.label}
                                        </span>
                                    )}
                                </div>
                                <div style={{
                                    fontSize: '11px',
                                    color: 'var(--text-muted)',
                                    marginTop: '5px',
                                    lineHeight: 1.5,
                                    wordBreak: 'break-word',
                                }}>
                                    {subtitle}
                                    {node.error && <span style={{ color: 'var(--danger)', marginLeft: '8px' }}>[{node.error}]</span>}
                                </div>
                            </div>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '8px', flexShrink: 0 }}>
                            <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                                padding: '5px 10px',
                                borderRadius: '999px',
                                background: palette.background,
                                border: `1px solid ${palette.border}`,
                                color: palette.accent,
                                fontSize: '11px',
                                fontWeight: 700,
                                whiteSpace: 'nowrap',
                            }}>
                                <span style={{
                                    width: '7px',
                                    height: '7px',
                                    borderRadius: '999px',
                                    background: palette.accent,
                                    boxShadow: node.state === 'operational' ? `0 0 10px ${palette.accent}` : 'none',
                                }} />
                                {describeServiceState(node.state)}
                            </span>
                            {node.chips && node.chips.length > 0 && (
                                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                    {node.chips.map((chip: string) => (
                                        <span key={chip} style={{
                                            fontSize: '10px',
                                            fontWeight: 700,
                                            letterSpacing: '0.04em',
                                            color: 'var(--text-secondary)',
                                            background: 'var(--surface-hover)',
                                            border: '1px solid var(--border-color)',
                                            borderRadius: '999px',
                                            padding: '4px 8px',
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
                        gap: '10px',
                        marginLeft: depth === 0 ? '18px' : '16px',
                        paddingLeft: '16px',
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
            className="animate-fade flex flex-col gap-6 overflow-auto"
            style={{
                paddingRight: '8px',
                minHeight: 'var(--app-viewport-height)',
                minWidth: 0,
                width: '100%',
                maxWidth: '100%',
                overflowX: 'hidden'
            }}
        >
            <header>
                <div className="flex justify-between items-center">
                    <div className="flex items-center gap-4">
                        {onMenuClick && (
                            <button
                                onClick={onMenuClick}
                                className="mobile-only-flex glass flex items-center justify-center"
                                style={{
                                    padding: '10px',
                                    border: 'none',
                                    color: 'var(--text-primary)',
                                    borderRadius: '12px',
                                    cursor: 'pointer'
                                }}
                            >
                                <Menu size={20} />
                            </button>
                        )}
                        <div>
                            <h2 style={{ fontSize: isMobile ? '20px' : '24px', fontWeight: 700 }}>{t('dashboard.title')}</h2>
                            <p style={{ color: 'var(--text-secondary)', fontSize: '14px' }}>{t('dashboard.subtitle')}</p>
                        </div>
                    </div>
                </div>
            </header>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '16px', minWidth: 0 }}>
                {mainStats.map((stat, i) => (
                    <motion.div
                        key={i}
                        whileHover={{ y: -4 }}
                        className="glass p-6 flex items-center gap-6"
                        style={{ minHeight: '100px', minWidth: 0 }}
                    >
                        <div className="flex items-center justify-center" style={{
                            width: '48px',
                            height: '48px',
                            borderRadius: '12px',
                            background: 'var(--surface-color)',
                            color: stat.color,
                            border: '1px solid var(--border-color)',
                            flexShrink: 0
                        }}>
                            <stat.icon size={24} />
                        </div>
                        <div style={{ overflow: 'hidden', flex: 1 }}>
                            <p style={{ fontSize: '12px', color: 'var(--text-muted)', fontWeight: 500, textTransform: 'uppercase' }}>{stat.label}</p>
                            <p style={{
                                fontSize: '15px',
                                fontWeight: 600,
                                marginTop: '2px',
                                whiteSpace: 'normal',
                                wordBreak: 'break-word',
                                lineHeight: '1.2'
                            }} title={stat.value}>{stat.value}</p>
                        </div>
                    </motion.div>
                ))}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fit, minmax(min(100%, 400px), 1fr))', gap: '24px', minWidth: 0 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '24px', minWidth: 0 }}>
                    {hasObjectBackend && (
                        <div className="glass" style={{ padding: '24px' }}>
                            <h3 style={{ fontSize: '16px', fontWeight: 600, marginBottom: '20px' }}>{t('dashboard.storagePool.title')}</h3>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
                            {systemStats ? (() => {
                                const pools = [...systemStats.storage.pools].sort((a, b) => a.path.localeCompare(b.path));
                                const groups: { [key: string]: any[] } = {};
                                pools.forEach(p => {
                                    if (!groups[p.group]) groups[p.group] = [];
                                    groups[p.group].push(p);
                                });

                                const groupElements = Object.entries(groups).map(([groupName, groupPools], groupIdx) => (
                                    <div key={groupIdx} className="glass" style={{
                                        padding: '16px',
                                        background: 'var(--surface-color)',
                                        border: '1px solid var(--border-color)',
                                        borderRadius: '12px'
                                    }}>
                                        <div style={{
                                            fontSize: '11px',
                                            color: 'var(--accent-primary)',
                                            fontWeight: 700,
                                            textTransform: 'uppercase',
                                            marginBottom: '12px',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '6px'
                                        }}>
                                            <Database size={12} />
                                            {t('dashboard.storagePool.mirrorGroup', { name: groupName })}
                                        </div>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                                            {groupPools.map((pool, i) => {
                                                const usagePercent = Math.round((pool.used_bytes / pool.total_bytes) * 100) || 0;
                                                const isFastest = systemStats.storage.pools[0]?.path === pool.path;
                                                const perf = pool.performance;

                                                return (
                                                    <div key={i}>
                                                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', alignItems: 'flex-end', gap: '12px', flexWrap: 'wrap' }}>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
                                                                <div
                                                                    title={pool.path}
                                                                    style={{
                                                                        fontSize: '14px',
                                                                        fontWeight: 500,
                                                                        minWidth: 0,
                                                                        overflow: 'hidden',
                                                                        textOverflow: 'ellipsis',
                                                                        whiteSpace: 'nowrap'
                                                                    }}
                                                                >
                                                                    {pool.path}
                                                                </div>
                                                                {isFastest && (
                                                                    <div style={{
                                                                        display: 'flex',
                                                                        alignItems: 'center',
                                                                        gap: '4px',
                                                                        background: 'var(--warning-soft)',
                                                                        color: 'var(--warning)',
                                                                        padding: '2px 6px',
                                                                        borderRadius: '4px',
                                                                        fontSize: '10px',
                                                                        fontWeight: 700,
                                                                        textTransform: 'uppercase',
                                                                        border: '1px solid var(--warning-border)'
                                                                    }}>
                                                                        <Zap size={10} fill="var(--warning)" />
                                                                        {t('dashboard.storagePool.fastest')}
                                                                    </div>
                                                                )}
                                                            </div>
                                                            <div style={{ textAlign: 'right', flexShrink: 0 }}>
                                                                <div style={{ fontSize: '13px', fontWeight: 600 }}>{usagePercent}%</div>
                                                                <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                                                                    {formatBytes(pool.used_bytes)} / {formatBytes(pool.total_bytes)}
                                                                </div>
                                                            </div>
                                                        </div>
                                                        <div style={{ height: '6px', background: 'var(--surface-hover)', borderRadius: '3px', overflow: 'hidden', marginBottom: '12px' }}>
                                                            <motion.div
                                                                initial={{ width: 0 }}
                                                                animate={{ width: `${usagePercent}%` }}
                                                                transition={{ type: 'spring', stiffness: 50, damping: 15 }}
                                                                style={{
                                                                    height: '100%',
                                                                    background: usagePercent > 90 ? 'var(--danger-solid)' : usagePercent > 70 ? 'var(--warning-solid)' : 'var(--accent-primary)',
                                                                    borderRadius: '3px'
                                                                }}
                                                            />
                                                        </div>

                                                        {perf && (
                                                            <div style={{
                                                                display: 'grid',
                                                                gridTemplateColumns: 'repeat(2, 1fr)',
                                                                gap: '8px',
                                                                background: 'var(--surface-color)',
                                                                padding: '8px',
                                                                borderRadius: '8px',
                                                                border: '1px solid var(--border-color)'
                                                            }}>
                                                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                                    <span style={{ fontSize: '9px', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{t('dashboard.storagePool.seqRead')}</span>
                                                                    <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>
                                                                        {perf.seq_read_mbps.toFixed(1)} <span style={{ fontSize: '10px', fontWeight: 400 }}>MiB/s</span>
                                                                    </span>
                                                                </div>
                                                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                                    <span style={{ fontSize: '9px', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{t('dashboard.storagePool.seqWrite')}</span>
                                                                    <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>
                                                                        {perf.seq_write_mbps.toFixed(1)} <span style={{ fontSize: '10px', fontWeight: 400 }}>MiB/s</span>
                                                                    </span>
                                                                </div>
                                                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                                    <span style={{ fontSize: '9px', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{t('dashboard.storagePool.randomIops')}</span>
                                                                    <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>
                                                                        {Math.round(perf.rand_read_iops)} <span style={{ fontSize: '10px', fontWeight: 400 }}>IOPS</span>
                                                                    </span>
                                                                </div>
                                                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                                    <span style={{ fontSize: '9px', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{t('dashboard.storagePool.latency')}</span>
                                                                    <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>
                                                                        {perf.latency_us} <span style={{ fontSize: '10px', fontWeight: 400 }}>μs</span>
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
                                                marginTop: '24px',
                                                padding: '16px',
                                                paddingTop: '32px',
                                                background: 'var(--info-soft)',
                                                borderRadius: '12px',
                                                border: '1px solid var(--info-border)',
                                                position: 'relative',
                                                overflow: 'hidden'
                                            }}>
                                                <div style={{
                                                    position: 'absolute',
                                                    top: 0,
                                                    left: 0,
                                                    padding: '4px 12px',
                                                    background: 'var(--accent-primary)',
                                                    color: 'white',
                                                    fontSize: '10px',
                                                    fontWeight: 800,
                                                    textTransform: 'uppercase',
                                                    borderBottomRightRadius: '8px',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: '6px'
                                                }}>
                                                    <Activity size={12} />
                                                    {t('dashboard.storagePool.fusePerformance')}
                                                </div>

                                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
                                                    <div>
                                                        <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>{t('dashboard.storagePool.seqRead')}</div>
                                                        <div style={{ fontSize: '20px', fontWeight: 700, color: 'var(--text-primary)' }}>
                                                            {fuseMetrics.fusePerf.seq_read_mbps.toFixed(1)} <span style={{ fontSize: '12px', fontWeight: 400 }}>MiB/s</span>
                                                        </div>
                                                        <div style={{ fontSize: '11px', color: 'var(--danger)', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                            <Zap size={10} style={{ transform: 'rotate(180deg)', color: 'var(--danger)' }} />
                                                            {t('dashboard.storagePool.fuseOverhead')}: {fuseMetrics.overheadRead.toFixed(1)}%
                                                        </div>
                                                    </div>
                                                    <div>
                                                        <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>{t('dashboard.storagePool.seqWrite')}</div>
                                                        <div style={{ fontSize: '20px', fontWeight: 700, color: 'var(--text-primary)' }}>
                                                            {fuseMetrics.fusePerf.seq_write_mbps.toFixed(1)} <span style={{ fontSize: '12px', fontWeight: 400 }}>MiB/s</span>
                                                        </div>
                                                        <div style={{ fontSize: '11px', color: 'var(--danger)', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                            <Zap size={10} style={{ transform: 'rotate(180deg)', color: 'var(--danger)' }} />
                                                            {t('dashboard.storagePool.fuseOverhead')}: {fuseMetrics.overheadWrite.toFixed(1)}%
                                                        </div>
                                                    </div>
                                                </div>

                                                <div style={{
                                                    marginTop: '12px',
                                                    paddingTop: '12px',
                                                    borderTop: '1px solid var(--border-color)',
                                                    fontSize: '11px',
                                                    color: 'var(--text-muted)',
                                                    display: 'flex',
                                                    justifyContent: 'space-between'
                                                }}>
                                                    <span>{t('dashboard.storagePool.rawPerformance')}</span>
                                                    <span style={{ fontWeight: 600 }}>{fuseMetrics.rawMaxRead.toFixed(1)} / {fuseMetrics.rawMaxWrite.toFixed(1)} MiB/s</span>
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
                        <div className="glass" style={{ padding: '24px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '8px' }}>
                                <h3 style={{ fontSize: '16px', fontWeight: 600 }}>{t('dashboard.queueMonitor.title')}</h3>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                    {queueStatus?.chat_priority_active && (
                                        <span style={{ fontSize: '11px', background: 'rgba(168, 85, 247, 0.25)', color: '#d8b4fe', padding: '2px 8px', borderRadius: '10px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                            <Zap size={11} />
                                            {t('dashboard.queueMonitor.chatPriority')}
                                        </span>
                                    )}
                                    <span style={{ fontSize: '11px', background: 'var(--accent-primary)', color: 'white', padding: '2px 8px', borderRadius: '10px' }}>
                                        {t('dashboard.queueMonitor.activeCount', {
                                            count: (queueStatus?.queues || []).reduce((sum, q) => sum + q.pending + q.deferred + q.running, 0),
                                        })}
                                    </span>
                                </div>
                            </div>

                            {(queueStatus?.queues?.length || 0) === 0 ? (
                                <p style={{ textAlign: 'center', padding: '20px', color: 'var(--text-muted)', fontSize: '14px' }}>
                                    {t('dashboard.queueMonitor.noTasks')}
                                </p>
                            ) : (
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '12px', alignItems: 'start' }}>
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
                                                    padding: '12px',
                                                    background: state === 'running' ? 'rgba(74, 222, 128, 0.04)' : 'var(--surface-color)',
                                                    border: `1px solid ${state === 'running' ? 'rgba(74, 222, 128, 0.35)' : state === 'paused' || state === 'waitingGpu' ? 'var(--warning-border)' : 'var(--border-color)'}`,
                                                    borderRadius: '12px',
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    gap: '10px',
                                                }}
                                            >
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                                    <div style={{ fontSize: '13px', fontWeight: 700 }}>
                                                        {t(`dashboard.queueMonitor.queueNames.${key}`, key)}
                                                    </div>
                                                    <span style={{ fontSize: '10px', display: 'flex', alignItems: 'center', gap: '5px', color: stateColor, fontWeight: 600 }}>
                                                        <span style={{
                                                            width: '6px', height: '6px', borderRadius: '50%', background: stateColor,
                                                            animation: state === 'running' ? 'pulse 1.5s infinite' : undefined,
                                                            display: 'inline-block',
                                                        }}></span>
                                                        {t(`dashboard.queueMonitor.state.${state}`)}
                                                    </span>
                                                </div>

                                                {mySlots.length > 0 && (
                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                                        {mySlots.map((slot) => (
                                                            <div key={slot.holder} style={{ fontSize: '10px', color: slot.yielded ? 'var(--warning)' : 'var(--text-muted)', display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                                                                <span style={{
                                                                    padding: '1px 6px', borderRadius: '8px', fontWeight: 600,
                                                                    background: slot.yielded ? 'var(--warning-soft)' : 'rgba(74, 222, 128, 0.15)',
                                                                    color: slot.yielded ? 'var(--warning)' : 'var(--success)',
                                                                }}>
                                                                    {slot.group}
                                                                </span>
                                                                {slot.yielded && <span>{t('dashboard.queueMonitor.pausedForChat')}</span>}
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}

                                                <div style={{ display: 'flex', gap: '10px', fontSize: '11px', color: 'var(--text-muted)', flexWrap: 'wrap' }}>
                                                    <span>{t('dashboard.queueMonitor.pendingShort')}: <span style={{ color: 'var(--warning)', fontWeight: 600 }}>{q.pending + q.deferred}</span></span>
                                                    <span>{t('dashboard.queueMonitor.runningShort')}: <span style={{ color: 'var(--success)', fontWeight: 600 }}>{q.running}</span></span>
                                                    {(q.waiting || 0) > 0 && (
                                                        <span>{t('dashboard.queueMonitor.waitingChildren')}: <span style={{ color: 'var(--info)', fontWeight: 600 }}>{q.waiting}</span></span>
                                                    )}
                                                    {q.failed > 0 && (
                                                        <span>{t('dashboard.queueMonitor.failedShort')}: <span style={{ color: 'var(--danger)', fontWeight: 600 }}>{q.failed}</span></span>
                                                    )}
                                                    {q.oldest_pending_seconds !== null && q.oldest_pending_seconds !== undefined && (q.pending + q.deferred) > 0 && (
                                                        <span>{t('dashboard.queueMonitor.oldestWait')}: {formatQueueDuration(q.oldest_pending_seconds)}</span>
                                                    )}
                                                </div>

                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '220px', overflowY: 'auto', paddingRight: '2px' }}>
                                                    <AnimatePresence initial={false}>
                                                        {running.map((task) => (
                                                            <motion.div
                                                                key={task.id}
                                                                layout
                                                                initial={{ opacity: 0, scale: 0.97 }}
                                                                animate={{ opacity: 1, scale: 1 }}
                                                                exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.15 } }}
                                                                style={{ padding: '7px 9px', background: 'rgba(74, 222, 128, 0.06)', border: '1px solid rgba(74, 222, 128, 0.18)', borderRadius: '8px' }}
                                                            >
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                                                                    <span style={{ width: '5px', height: '5px', borderRadius: '50%', background: 'var(--success-solid)', animation: 'pulse 1.5s infinite', flexShrink: 0 }}></span>
                                                                    <span title={queueTaskTarget(task.payload)} style={{ fontSize: '11px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                                                                        {queueTaskTarget(task.payload)}
                                                                    </span>
                                                                    <span style={{ fontSize: '9px', color: 'var(--text-muted)', flexShrink: 0 }}>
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
                                                                style={{ padding: '6px 9px', background: 'var(--surface-color)', border: '1px solid var(--border-color)', borderRadius: '8px', opacity: 0.7 }}
                                                            >
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                                                                    <span style={{ width: '4px', height: '4px', borderRadius: '50%', background: 'var(--warning-solid)', flexShrink: 0 }}></span>
                                                                    <span title={queueTaskTarget(task.payload)} style={{ fontSize: '10px', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                                        {queueTaskTarget(task.payload)}
                                                                    </span>
                                                                </div>
                                                            </motion.div>
                                                        ))}
                                                    </AnimatePresence>
                                                    {failed.map((task) => (
                                                        <div key={task.id} style={{ padding: '6px 9px', background: 'var(--danger-soft)', border: '1px solid var(--danger-border)', borderRadius: '8px' }}>
                                                            <div title={queueTaskTarget(task.payload)} style={{ fontSize: '10px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                                {queueTaskTarget(task.payload)}
                                                            </div>
                                                            {task.last_error && (
                                                                <div title={task.last_error} style={{ fontSize: '9px', color: 'var(--danger)', marginTop: '2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                                    {task.last_error}
                                                                </div>
                                                            )}
                                                        </div>
                                                    ))}
                                                    {running.length === 0 && pending.length === 0 && failed.length === 0 && (
                                                        <div style={{ fontSize: '11px', color: 'var(--text-muted)', textAlign: 'center', padding: '8px 0' }}>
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

                <div style={{ display: 'flex', flexDirection: 'column', gap: '24px', minWidth: 0 }}>
                    <div className="glass" style={{ padding: '24px' }}>
                        <h3 style={{ fontSize: '16px', fontWeight: 600, marginBottom: '16px' }}>{t('dashboard.overview.title')}</h3>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '16px' }}>
                            <div style={{ borderRight: '1px solid var(--border-color)', paddingRight: '12px' }}>
                                <div style={{ marginBottom: '16px' }}>
                                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                        <Server size={12} /> {t('dashboard.overview.os')}
                                    </div>
                                    <div style={{ fontSize: '13px', fontWeight: 500, marginTop: '4px' }}>{systemStats?.system.os || '...'}</div>
                                </div>
                                <div style={{ marginBottom: '16px' }}>
                                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                        <Activity size={12} /> {t('dashboard.overview.uptime')}
                                    </div>
                                    <div style={{ fontSize: '13px', fontWeight: 500, marginTop: '4px' }}>{formatUptime(systemStats?.system.uptime_seconds)}</div>
                                </div>
                                <div>
                                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                        <HardDrive size={12} /> {t('dashboard.overview.mountPoint')}
                                    </div>
                                    <div style={{ fontSize: '12px', fontWeight: 500, marginTop: '4px', overflow: 'hidden', textOverflow: 'ellipsis' }}><code>{systemStats?.config.mount_point || '...'}</code></div>
                                </div>
                            </div>
                            <div style={{ paddingLeft: '4px' }}>
                                <div style={{ marginBottom: '16px' }}>
                                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                        <Cpu size={12} /> {t('dashboard.overview.cpu')}
                                    </div>
                                    <div style={{ fontSize: '13px', fontWeight: 500, marginTop: '4px', whiteSpace: 'normal', wordBreak: 'break-word' }} title={systemStats?.cpu.model}>
                                        {systemStats?.cpu.model || '...'}
                                    </div>
                                </div>
                                <div style={{ marginBottom: '16px' }}>
                                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                        <Shield size={12} /> {t('dashboard.overview.ramTotal')}
                                    </div>
                                    <div style={{ fontSize: '13px', fontWeight: 500, marginTop: '4px' }}>{systemStats ? formatBytes(systemStats.memory.total_bytes) : '...'}</div>
                                </div>
                                <div>
                                    <div style={{ fontSize: '11px', color: 'var(--text-muted)', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                        <Database size={12} /> {t('dashboard.overview.coreDb')}
                                    </div>
                                    <div style={{ fontSize: '13px', fontWeight: 500, marginTop: '4px' }}>{systemStats?.config?.db_type.toUpperCase() || '...'}</div>
                                </div>
                            </div>
                        </div>
                        <div style={{ marginTop: '20px', paddingTop: '16px', borderTop: '1px solid var(--border-color)' }}>
                            <div style={{ fontSize: '11px', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '8px' }}>{t('dashboard.overview.ragModels')}</div>
                            <div style={{ padding: '10px', background: 'var(--surface-color)', borderRadius: '8px', border: '1px solid var(--border-color)', fontSize: '12px' }}>
                                <div><span style={{ color: 'var(--warning)', fontWeight: 600 }}>{t('dashboard.overview.chat')}:</span> {describeRuntime(status?.models?.chat)}</div>
                                <div style={{ marginTop: '4px' }}>{describeRuntime(status?.models?.caption)}</div>
                                <div style={{ marginTop: '4px' }}><span style={{ color: 'var(--accent-primary)', fontWeight: 600 }}>{t('dashboard.overview.embed')}:</span> {describeRuntime(status?.models?.embedding)}</div>
                                <div style={{ marginTop: '4px' }}><span style={{ color: 'var(--success)', fontWeight: 600 }}>{t('dashboard.overview.ocr')}:</span> {describeOcr(aiWorkerOcrStatus || status?.models?.ocr)}</div>
                                <div style={{ marginTop: '4px' }}><span style={{ color: '#fb7185', fontWeight: 600 }}>{t('dashboard.overview.face')}:</span> {describeFace(aiWorkerFaceStatus)}</div>
                            </div>
                        </div>
                    </div>

                    {showLegacyBenchmarks && (
                    <div className="glass" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
                            <h3 style={{ fontSize: '16px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <Activity size={16} />
                                {t('dashboard.benchmarks.title')}
                            </h3>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                <span style={{
                                    fontSize: '11px',
                                    background: 'var(--surface-hover)',
                                    color: 'var(--text-secondary)',
                                    padding: '2px 8px',
                                    borderRadius: '10px',
                                    border: '1px solid var(--border-color)',
                                }}>
                                    {startupBenchmarkOverallLabel}
                                </span>
                                <span style={{
                                    fontSize: '11px',
                                    background: 'var(--accent-primary)',
                                    color: 'white',
                                    padding: '2px 8px',
                                    borderRadius: '10px'
                                }}>
                                    {startupBenchmarkCompleted}/{startupBenchmarkItems.length || 0}
                                </span>
                            </div>
                        </div>
                        <p style={{ color: 'var(--text-muted)', fontSize: '13px', lineHeight: 1.5 }}>
                            {t('dashboard.benchmarks.subtitle')}
                        </p>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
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
                                            padding: '12px 14px',
                                            borderRadius: '12px',
                                            background: 'var(--surface-color)',
                                            border: `1px solid ${palette.border}`,
                                        }}
                                    >
                                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' }}>
                                            <div style={{ minWidth: 0, flex: 1 }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                                    <span style={{ fontSize: '13px', fontWeight: 700, lineHeight: 1.3 }}>
                                                        {describeBenchmarkLabel(item.key)}
                                                    </span>
                                                    {!item.enabled && (
                                                        <span style={{
                                                            fontSize: '10px',
                                                            fontWeight: 700,
                                                            letterSpacing: '0.04em',
                                                            color: 'var(--text-secondary)',
                                                            background: 'var(--surface-active)',
                                                            border: '1px solid var(--border-strong)',
                                                            borderRadius: '999px',
                                                            padding: '3px 7px',
                                                        }}>
                                                            {t('dashboard.benchmarks.disabled')}
                                                        </span>
                                                    )}
                                                </div>
                                                {item.detail && (
                                                    <div style={{
                                                        fontSize: '11px',
                                                        color: 'var(--text-muted)',
                                                        marginTop: '5px',
                                                        lineHeight: 1.5,
                                                        wordBreak: 'break-word',
                                                    }}>
                                                        {item.detail}
                                                    </div>
                                                )}
                                                {item.error && (
                                                    <div style={{
                                                        fontSize: '11px',
                                                        color: 'var(--danger)',
                                                        marginTop: '5px',
                                                        lineHeight: 1.5,
                                                        wordBreak: 'break-word',
                                                    }}>
                                                        {item.error}
                                                    </div>
                                                )}
                                            </div>
                                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '8px', flexShrink: 0 }}>
                                                <span style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '6px',
                                                    padding: '5px 10px',
                                                    borderRadius: '999px',
                                                    background: palette.background,
                                                    border: `1px solid ${palette.border}`,
                                                    color: palette.accent,
                                                    fontSize: '11px',
                                                    fontWeight: 700,
                                                    whiteSpace: 'nowrap',
                                                }}>
                                                    <span style={{
                                                        width: '7px',
                                                        height: '7px',
                                                        borderRadius: '999px',
                                                        background: palette.accent,
                                                    }} />
                                                    {describeBenchmarkStatus(item)}
                                                </span>
                                                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                                    {typeof item.duration_ms === 'number' && (
                                                        <span style={{
                                                            fontSize: '10px',
                                                            fontWeight: 700,
                                                            letterSpacing: '0.04em',
                                                            color: 'var(--text-secondary)',
                                                            background: 'var(--surface-hover)',
                                                            border: '1px solid var(--border-color)',
                                                            borderRadius: '999px',
                                                            padding: '4px 8px',
                                                            whiteSpace: 'nowrap',
                                                        }}>
                                                            {formatBenchmarkDuration(item.duration_ms)}
                                                        </span>
                                                    )}
                                                    {typeof item.metric_value === 'number' && item.metric_label && (
                                                        <span style={{
                                                            fontSize: '10px',
                                                            fontWeight: 700,
                                                            letterSpacing: '0.04em',
                                                            color: 'var(--text-secondary)',
                                                            background: 'var(--surface-hover)',
                                                            border: '1px solid var(--border-color)',
                                                            borderRadius: '999px',
                                                            padding: '4px 8px',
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
                                                        marginTop: '8px',
                                                    }}>
                                                        <div style={{
                                                            display: 'grid',
                                                            gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                                                            gap: '4px',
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
                                                                                ? '999px 0 0 999px'
                                                                                : tierIdx === BENCHMARK_PERFORMANCE_COLORS.length - 1
                                                                                    ? '0 999px 999px 0'
                                                                                    : '0',
                                                                            background: active
                                                                                ? color
                                                                                : 'var(--surface-active)',
                                                                            boxShadow: active
                                                                                ? `0 0 0 1px ${color}33, 0 0 10px ${color}22`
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
                                <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>{t('dashboard.benchmarks.empty')}</p>
                            )}
                        </div>
                    </div>
                    )}

                    <div className="glass" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <h3 style={{ fontSize: '16px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <Globe size={16} />
                                {t('dashboard.published.title')}
                            </h3>
                            <span style={{
                                fontSize: '11px',
                                background: 'var(--accent-primary)',
                                color: 'white',
                                padding: '2px 8px',
                                borderRadius: '10px'
                            }}>
                                {t('dashboard.published.count', { count: publishedPages.length })}
                            </span>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '300px', overflowY: 'auto', paddingRight: '4px' }}>
                            {config?.allow_publishing === false && (
                                <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>{t('dashboard.published.disabled', 'Publishing is disabled')}</p>
                            )}
                            {config?.allow_publishing !== false && publishedPagesLoading && publishedPages.length === 0 && (
                                <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>{t('dashboard.published.loading')}</p>
                            )}
                            {config?.allow_publishing !== false && !publishedPagesLoading && publishedPages.length === 0 && (
                                <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>{t('dashboard.published.empty')}</p>
                            )}
                            {config?.allow_publishing !== false && publishedPagesError && publishedPages.length === 0 && (
                                <p style={{ color: 'var(--danger)', fontSize: '12px' }}>{publishedPagesError}</p>
                            )}
                            {config?.allow_publishing !== false && publishedPages.map((p) => {
                                const url = `/pages/${p.slug}`;
                                return (
                                    <div key={p.slug} style={{
                                        display: 'grid',
                                        gridTemplateColumns: '1fr auto',
                                        alignItems: 'center',
                                        padding: '10px 12px',
                                        borderRadius: '10px',
                                        background: 'var(--surface-color)',
                                        border: '1px solid var(--border-color)',
                                        gap: '10px'
                                    }}>
                                        <div style={{ minWidth: 0 }}>
                                            <div style={{ fontSize: '12px', fontWeight: 700, fontFamily: '"JetBrains Mono", monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                {(p.slug || '').substring(0, 10).toUpperCase()}
                                            </div>
                                            {(p.has_password || p.expires_at) && (
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px' }}>
                                                    {p.has_password && (
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '2px 5px', borderRadius: '4px', background: 'var(--accent-soft)', color: 'var(--accent-primary)', fontSize: '10px', fontWeight: 700 }}>
                                                            <LockIcon size={10} />
                                                        </span>
                                                    )}
                                                    {p.expires_at && (
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 5px', borderRadius: '4px', background: 'var(--surface-active)', color: 'var(--text-secondary)', fontSize: '10px', fontWeight: 700 }}>
                                                            <Calendar size={10} />
                                                            {new Date(p.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                            <a
                                                href={url}
                                                target="_blank"
                                                rel="noreferrer"
                                                style={{
                                                    padding: '1px 4px',
                                                    borderRadius: '4px',
                                                    background: 'var(--accent-soft)',
                                                    border: '1px solid var(--border-color)',
                                                    color: 'var(--accent-primary)',
                                                    cursor: 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    transition: 'all 0.15s ease',
                                                    width: '22px',
                                                    height: '20px',
                                                    textDecoration: 'none'
                                                }}
                                                title={t('dashboard.published.open')}
                                            >
                                                <ExternalLink size={12} />
                                            </a>
                                            <button
                                                onClick={() => copyPublishedUrl(p.slug)}
                                                style={{
                                                    padding: '1px 4px',
                                                    borderRadius: '4px',
                                                    background: 'var(--accent-soft)',
                                                    border: '1px solid var(--border-color)',
                                                    color: copiedSlug === p.slug ? 'var(--success)' : 'var(--accent-primary)',
                                                    cursor: 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    transition: 'all 0.15s ease',
                                                    width: '22px',
                                                    height: '20px'
                                                }}
                                                title={t('dashboard.published.copy')}
                                            >
                                                {copiedSlug === p.slug ? <Check size={12} /> : <Copy size={12} />}
                                            </button>
                                            <button
                                                onClick={() => setPublishToDelete(p.slug)}
                                                style={{
                                                    padding: '1px 4px',
                                                    borderRadius: '4px',
                                                    background: 'var(--danger-soft)',
                                                    border: '1px solid var(--danger-border)',
                                                    color: 'var(--danger)',
                                                    cursor: 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    transition: 'all 0.15s ease',
                                                    width: '22px',
                                                    height: '20px'
                                                }}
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

                    <div className="glass" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                            <h3 style={{ fontSize: '16px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <Globe size={16} />
                                {t('dashboard.shares.title', 'Shared Links')}
                            </h3>
                            <span style={{
                                fontSize: '11px',
                                background: 'var(--accent-primary)',
                                color: 'white',
                                padding: '2px 8px',
                                borderRadius: '10px'
                            }}>
                                {t('dashboard.shares.count', { count: shares.length })}
                            </span>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '300px', overflowY: 'auto', paddingRight: '4px' }}>
                            {config?.allow_sharing === false && (
                                <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>{t('dashboard.shares.disabled', 'Sharing is disabled')}</p>
                            )}
                            {config?.allow_sharing !== false && sharesLoading && shares.length === 0 && (
                                <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>{t('dashboard.shares.loading', 'Loading...')}</p>
                            )}
                            {config?.allow_sharing !== false && !sharesLoading && shares.length === 0 && (
                                <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>{t('dashboard.shares.empty', 'No shared links')}</p>
                            )}
                            {config?.allow_sharing !== false && sharesError && shares.length === 0 && (
                                <p style={{ color: 'var(--danger)', fontSize: '12px' }}>{sharesError}</p>
                            )}
                            {config?.allow_sharing !== false && shares.map((s) => {
                                const shortToken = (s.token || '').substring(0, 10).toUpperCase();
                                return (
                                    <div key={s.token} style={{
                                        display: 'grid',
                                        gridTemplateColumns: '1fr auto',
                                        alignItems: 'center',
                                        padding: '10px 12px',
                                        borderRadius: '10px',
                                        background: 'var(--surface-color)',
                                        border: '1px solid var(--border-color)',
                                        gap: '10px'
                                    }}>
                                        <div style={{ minWidth: 0 }}>
                                            <div style={{ fontSize: '12px', fontWeight: 700, fontFamily: '"JetBrains Mono", monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                {shortToken}
                                            </div>
                                            <div style={{ fontSize: '11px', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                {s.inode_name || `inode:${s.inode_id}`}
                                            </div>
                                            {(s.has_password || s.expires_at) && (
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginTop: '4px' }}>
                                                    {s.has_password && (
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '2px 5px', borderRadius: '4px', background: 'var(--accent-soft)', color: 'var(--accent-primary)', fontSize: '10px', fontWeight: 700 }}>
                                                            <LockIcon size={10} />
                                                        </span>
                                                    )}
                                                    {s.expires_at && (
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 5px', borderRadius: '4px', background: 'var(--surface-active)', color: 'var(--text-secondary)', fontSize: '10px', fontWeight: 700 }}>
                                                            <Calendar size={10} />
                                                            {new Date(s.expires_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                            <a
                                                href={`/share/${s.token}`}
                                                target="_blank"
                                                rel="noreferrer"
                                                style={{
                                                    padding: '1px 4px',
                                                    borderRadius: '4px',
                                                    background: 'var(--accent-soft)',
                                                    border: '1px solid var(--border-color)',
                                                    color: 'var(--accent-primary)',
                                                    cursor: 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    transition: 'all 0.15s ease',
                                                    width: '22px',
                                                    height: '20px',
                                                    textDecoration: 'none'
                                                }}
                                                title={t('dashboard.shares.open', 'Open')}
                                            >
                                                <ExternalLink size={12} />
                                            </a>
                                            <button
                                                onClick={() => copyShareUrl(s.token)}
                                                style={{
                                                    padding: '1px 4px',
                                                    borderRadius: '4px',
                                                    background: 'var(--accent-soft)',
                                                    border: '1px solid var(--border-color)',
                                                    color: copiedToken === s.token ? 'var(--success)' : 'var(--accent-primary)',
                                                    cursor: 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    transition: 'all 0.15s ease',
                                                    width: '22px',
                                                    height: '20px'
                                                }}
                                                title={t('dashboard.shares.copy', 'Copy')}
                                            >
                                                {copiedToken === s.token ? <Check size={12} /> : <Copy size={12} />}
                                            </button>
                                            <button
                                                onClick={() => setShareToDelete(s.token)}
                                                style={{
                                                    padding: '1px 4px',
                                                    borderRadius: '4px',
                                                    background: 'var(--danger-soft)',
                                                    border: '1px solid var(--danger-border)',
                                                    color: 'var(--danger)',
                                                    cursor: 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    transition: 'all 0.15s ease',
                                                    width: '22px',
                                                    height: '20px'
                                                }}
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

                    <div className="glass" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                            <div>
                                <h3 style={{ fontSize: '16px', fontWeight: 600 }}>{t('dashboard.services.title')}</h3>
                            </div>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                            {renderTopologyNode(serviceTopologyRoot, 0)}
                        </div>
                    </div>
                </div>
            </div>

            <div style={{ padding: '0 0 24px 0' }}>
                <StorageTreemap data={diskUsage} />
            </div>

            <PublishDeleteConfirmModal
                isOpen={!!publishToDelete}
                slug={publishToDelete || ''}
                onClose={() => setPublishToDelete(null)}
                onConfirm={async () => {
                    if (!publishToDelete) return;
                    try {
                        await axios.delete(`/api/fs/pages/${publishToDelete}`);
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
                        await axios.delete(`/api/fs/shares/${shareToDelete}`);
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
        </div>
    );
};

export default Dashboard;
