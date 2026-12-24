import { createContext, useContext } from 'react';

export interface User {
    uid: number;
    username: string;
    is_admin: boolean;
}

export interface UserContextType {
    user: User | null;
    isLoading: boolean;
    isAuthenticated: boolean;
    isOffline: boolean;
    /** The HTTP status of the failure that `isOffline` stands for; null when nothing answered. */
    offlineStatus: number | null;
    login: () => void;
    logout: () => void;
    refreshUser: () => Promise<void>;
}

export const UserContext = createContext<UserContextType | undefined>(undefined);

export const useUser = () => {
    const context = useContext(UserContext);
    if (context === undefined) {
        throw new Error('useUser must be used within a UserProvider');
    }
    return context;
};
