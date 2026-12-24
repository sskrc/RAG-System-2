import React, { useState, useEffect, type ReactNode } from 'react';

import { apiClient, isApiError, onAuthFailure, apiUrl, routes } from '../lib/api';
import { UserContext, type User } from './UserContext';

const getCurrentReturnTo = () => {
    const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    return returnTo || '/';
};

const buildLoginUrl = () => {
    const url = new URL(apiUrl(routes.authLogin), window.location.origin);
    url.searchParams.set('return_to', getCurrentReturnTo());
    return `${url.pathname}${url.search}`;
};

const buildLogoutUrl = () => {
    const url = new URL(apiUrl(routes.authLogout), window.location.origin);
    return `${url.pathname}${url.search}`;
};

export const UserProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [user, setUser] = useState<User | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [isAuthenticated, setIsAuthenticated] = useState(true);
    const [isOffline, setIsOffline] = useState(false);
    const [offlineStatus, setOfflineStatus] = useState<number | null>(null);
    const redirectingToLoginRef = React.useRef(false);

    const login = () => {
        window.location.href = buildLoginUrl();
    };

    const logout = () => {
        // A POST, the only way the server takes a logout (SC-29: as a GET, a
        // link or an image on any page logged the reader out). A form, so
        // the answer's redirect to the IdP's logout page opens in this window.
        const form = document.createElement('form');
        form.method = 'post';
        form.action = buildLogoutUrl();
        document.body.appendChild(form);
        form.submit();
    };

    // Only the signed-in pages mount this (App picks the shared page for a
    // share link), so a 401 here always means "sign in again".
    useEffect(() => {
        // Registered on the app's own client rather than as a global axios
        // interceptor: a share-link visitor is *expected* to be
        // unauthenticated, and the client already skips /api/auth/ itself.
        return onAuthFailure((error) => {
            if (error.status !== 401 || redirectingToLoginRef.current) return;
            redirectingToLoginRef.current = true;
            window.location.href = buildLoginUrl();
        });
    }, []);

    const fetchUserInfo = React.useCallback(async () => {
        setIsLoading(true);
        try {
            const response = await apiClient.get(apiUrl(routes.userInfo));
            setUser(response.data);
            setIsAuthenticated(true);
            setIsOffline(false);
        } catch (error: unknown) {
            console.error('Failed to fetch user info:', error);
            const status = isApiError(error) ? error.status : undefined;
            const apiError = isApiError(error) ? error.code : undefined;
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
            if (status === 401) {
                setIsAuthenticated(false);
                setUser(null);
                setIsOffline(false);
                window.location.href = buildLoginUrl();
            } else if (status === undefined || status >= 500) {
                // Network error or server-side crash/proxy error
                setIsOffline(true);
                setOfflineStatus(status ?? null);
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
    }, []);

    useEffect(() => {
        void fetchUserInfo();
    }, [fetchUserInfo]);

    // Who is signed in, and nothing else: the hidden-files preference is
    // useShowHidden's and the speed test the settings page's
    // (architecture-review-ui-shell-2026-10-18.md).
    return (
        <UserContext.Provider value={{
            user,
            isLoading,
            isAuthenticated,
            isOffline,
            offlineStatus,
            login,
            logout,
            refreshUser: fetchUserInfo,
        }}>
            {children}
        </UserContext.Provider>
    );
};
