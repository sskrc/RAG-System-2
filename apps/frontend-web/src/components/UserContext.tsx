import React, { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import axios from 'axios';

interface User {
    uid: number;
    username: string;
    is_admin: boolean;
}

interface UserContextType {
    user: User | null;
    showHidden: boolean;
    setShowHidden: (show: boolean) => void;
    isLoading: boolean;
    isAuthenticated: boolean;
    isOffline: boolean;
    login: () => void;
    logout: () => void;
    refreshUser: () => Promise<void>;
    networkSpeed: number | null; // in Mbps
    runSpeedTest: () => Promise<void>;
    saveData: boolean | null;
    effectiveType: string | null;
    connectionType: string | null;
}

const UserContext = createContext<UserContextType | undefined>(undefined);

const getCurrentReturnTo = () => {
    const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    return returnTo || '/';
};

const buildLoginUrl = () => {
    const url = new URL('/api/auth/login', window.location.origin);
    url.searchParams.set('return_to', getCurrentReturnTo());
    return `${url.pathname}${url.search}`;
};

const buildLogoutUrl = () => {
    const url = new URL('/api/auth/logout', window.location.origin);
    return `${url.pathname}${url.search}`;
};

export const UserProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [showHidden, setShowHiddenState] = useState<boolean>(localStorage.getItem('rag_system_show_hidden') === 'true');
    const [user, setUser] = useState<User | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isAuthenticated, setIsAuthenticated] = useState(true);
    const [isOffline, setIsOffline] = useState(false);
    const [networkSpeed, setNetworkSpeed] = useState<number | null>(null);
    const [saveData, setSaveData] = useState<boolean | null>(null);
    const [effectiveType, setEffectiveType] = useState<string | null>(null);
    const [connectionType, setConnectionType] = useState<string | null>(null);
    const isPublicRoute = window.location.pathname.startsWith('/share/') || window.location.pathname.startsWith('/pages/');
    const redirectingToLoginRef = React.useRef(false);

    const setShowHidden = (show: boolean) => {
        setShowHiddenState(show);
        localStorage.setItem('rag_system_show_hidden', String(show));
    };

    const login = () => {
        window.location.href = buildLoginUrl();
    };

    const logout = () => {
        window.location.href = buildLogoutUrl();
    };

    useEffect(() => {
        const interceptorId = axios.interceptors.response.use(
            response => response,
            error => {
                const status = error.response?.status;
                const requestUrl = String(error.config?.url || '');
                if (
                    status === 401 &&
                    !isPublicRoute &&
                    !requestUrl.includes('/api/auth/') &&
                    !redirectingToLoginRef.current
                ) {
                    redirectingToLoginRef.current = true;
                    window.location.href = buildLoginUrl();
                }
                return Promise.reject(error);
            }
        );

        return () => {
            axios.interceptors.response.eject(interceptorId);
        };
    }, [isPublicRoute]);

    const fetchUserInfo = React.useCallback(async () => {
        if (isPublicRoute) {
            setIsLoading(false);
            setIsAuthenticated(true);
            setIsOffline(false);
            setUser(null);
            return;
        }

        setIsLoading(true);
        try {
            const response = await axios.get('/api/fs/user/info');
            setUser(response.data);
            setIsAuthenticated(true);
            setIsOffline(false);
        } catch (error: any) {
            console.error('Failed to fetch user info:', error);
            const status = error.response?.status;
            const apiError = error.response?.data?.error;
            if (status === 503 && apiError === 'setup_in_progress') {
                // Backend is in setup mode; don't treat as offline.
                setIsOffline(false);
                setIsAuthenticated(true);
                setUser(null);
                setIsLoading(false);
                return;
            }
            if (status === 404 && apiError === 'setup_required') {
                setIsOffline(false);
                setIsAuthenticated(true);
                setUser(null);
                setIsLoading(false);
                return;
            }
            if (error.response && error.response.status === 401) {
                setIsAuthenticated(false);
                setUser(null);
                setIsOffline(false);
                // Automatic redirect to login (except public share/page routes)
                if (!isPublicRoute) {
                    window.location.href = buildLoginUrl();
                }
            } else if (!error.response || error.response.status >= 500) {
                // Network error or server-side crash/proxy error
                setIsOffline(true);
                setIsAuthenticated(false);
                setUser(null);
            } else {
                // Other errors (403, 400 etc)
                setIsOffline(false);
                setUser({ uid: 0, username: `Guest`, is_admin: false });
                setIsAuthenticated(true);
            }
        } finally {
            setIsLoading(false);
        }
    }, [isPublicRoute]);

    const runSpeedTest = React.useCallback(async () => {
        try {
            // 1) Use Network Information API if available (no traffic)
            const conn: any = (navigator as any).connection || (navigator as any).mozConnection || (navigator as any).webkitConnection;
            if (conn && typeof conn.saveData === 'boolean') {
                setSaveData(conn.saveData);
            }
            if (conn && typeof conn.effectiveType === 'string') {
                setEffectiveType(conn.effectiveType);
            }
            if (conn && typeof conn.type === 'string') {
                setConnectionType(conn.type);
            }
            const downlinkHint = (conn?.downlink && typeof conn.downlink === 'number') ? Number(conn.downlink.toFixed(2)) : null;
            // If Save-Data or very slow network, avoid active download
            if (conn?.saveData || ['slow-2g', '2g', '3g'].includes(conn?.effectiveType)) {
                setNetworkSpeed(downlinkHint);
                return;
            }

            // 2) Lightweight range-based download (~100KB)
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 5000);
            const startTime = performance.now();
            const res = await fetch('/api/fs/system/speed-test', {
                method: 'GET',
                headers: {
                    'Cache-Control': 'no-cache',
                    'Accept-Encoding': 'identity',
                    'Range': 'bytes=0-102399' // first 100KB
                },
                cache: 'no-store',
                signal: controller.signal
            });
            clearTimeout(timeout);

            if (!res.ok && res.status !== 206) {
                throw new Error(`Speed test failed: status ${res.status}`);
            }

            const buffer = await res.arrayBuffer();
            const endTime = performance.now();

            const durationMs = endTime - startTime;

            // Prefer transferSize from PerformanceEntry (actual on-wire size, compressed)
            let sizeBytes = buffer.byteLength;
            const entries = performance.getEntriesByName('/api/fs/system/speed-test');
            if (entries && entries.length > 0) {
                const last = entries[entries.length - 1] as PerformanceResourceTiming;
                if (last.transferSize && last.transferSize > 0) {
                    sizeBytes = last.transferSize;
                }
            }

            if (sizeBytes === 0 || durationMs === 0) throw new Error('Empty speed-test response');

            const speedBps = (sizeBytes * 8) / (durationMs / 1000);
            const speedMbps = speedBps / 1_000_000;

            setNetworkSpeed(Number(speedMbps.toFixed(2)));
        } catch (error) {
            console.error('Speed test failed:', error);
            const conn: any = (navigator as any).connection || (navigator as any).mozConnection || (navigator as any).webkitConnection;
            const fallback = (conn?.downlink && typeof conn.downlink === 'number') ? Number(conn.downlink.toFixed(2)) : null;
            setNetworkSpeed(fallback);
        }
    }, []);

    useEffect(() => {
        if (isPublicRoute) {
            setIsLoading(false);
            setIsAuthenticated(true);
            setIsOffline(false);
            setUser(null);
            return;
        }

        fetchUserInfo();
        const conn: any = (navigator as any).connection || (navigator as any).mozConnection || (navigator as any).webkitConnection;
        const handler = () => runSpeedTest();
        if (conn && typeof conn.addEventListener === 'function') {
            conn.addEventListener('change', handler);
        }
        return () => {
            if (conn && typeof conn.removeEventListener === 'function') {
                conn.removeEventListener('change', handler);
            }
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fetchUserInfo, runSpeedTest, isPublicRoute]);

    return (
        <UserContext.Provider value={{
            user,
            showHidden,
            setShowHidden,
            isLoading,
            isAuthenticated,
            isOffline,
            login,
            logout,
            refreshUser: fetchUserInfo,
            networkSpeed,
            runSpeedTest,
            saveData,
            effectiveType,
            connectionType
        }}>
            {children}
        </UserContext.Provider>
    );
};

export const useUser = () => {
    const context = useContext(UserContext);
    if (context === undefined) {
        throw new Error('useUser must be used within a UserProvider');
    }
    return context;
};
