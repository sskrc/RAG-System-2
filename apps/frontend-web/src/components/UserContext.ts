import { createContext, useContext } from 'react';

export interface User {
    uid: number;
    username: string;
    is_admin: boolean;
}

export interface UserContextType {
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

export const UserContext = createContext<UserContextType | undefined>(undefined);

export const useUser = () => {
    const context = useContext(UserContext);
    if (context === undefined) {
        throw new Error('useUser must be used within a UserProvider');
    }
    return context;
};
