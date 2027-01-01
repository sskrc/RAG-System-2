import { useState, useEffect, useCallback, lazy, Suspense, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import Sidebar from './components/Sidebar';
import { UserProvider } from './components/UserProvider';
import { useUser } from './components/UserContext';
import { applyBrandingFavicon, applyDefaultFavicon } from './utils/favicon';
import { UserJobsProvider } from './contexts/UserJobsProvider';
import { useUserJobs } from './contexts/UserJobsContext';
import { FileUploadProvider } from './contexts/FileUploadProvider';
import { useFileUploadGlobal } from './contexts/FileUploadContext';
import { useConfig, type ConfigLoadError } from './contexts/ConfigContext';
import ErrorBoundary from './components/common/ErrorBoundary';
import StatusPane from './components/common/StatusPane';
import { isTabAvailable, navigate, tabPath, useActiveTab, type TabAccess, type TabId } from './router';
import { tabPages } from './tabPages';
import { usePart } from './utils/lazyPart';
import styles from './PrivateAppShell.module.css';

const SetupWizard = lazy(() => import('./components/SetupWizard'));
const BackendOffline = lazy(() => import('./components/BackendOffline'));
const AppJobMonitor = lazy(() => import('./components/AppJobMonitor'));

const FileExplorer = tabPages.explorer;
const PhotoExplorer = tabPages.photos;
const ChatInterface = tabPages.chat;
const Dashboard = tabPages.dashboard;
const LogViewer = tabPages.logs;
const Settings = tabPages.settings;

const isSetupRequiredError = (error: ConfigLoadError | null) => {
  if (!error?.status) return false;
  return (
    (error.status === 404 && error.apiError === 'setup_required') ||
    (error.status === 503 && error.apiError === 'setup_in_progress')
  );
};

const isApiDownError = (error: ConfigLoadError | null) => {
  if (!error?.status) return Boolean(error);
  if (isSetupRequiredError(error)) return false;
  if (error.status === 401 || error.status === 403) return false;
  return error.status === 502 || error.status === 504 || error.status >= 500;
};

const JobMonitoringHost = () => {
  const { jobs: fsJobs } = useFileUploadGlobal();
  const { jobs: userJobs } = useUserJobs();

  const hasJobs = fsJobs.length > 0 || userJobs.length > 0;
  if (!hasJobs) return null;

  return (
    <Suspense fallback={null}>
      <AppJobMonitor />
    </Suspense>
  );
};

const AppContent = () => {
  const { t } = useTranslation();
  // The page is the URL's: a sidebar click, Back and a link from another page
  // all move the URL, and the tab follows it (architecture-review-router-2026-10-18.md).
  const urlTab = useActiveTab();
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const { user, isLoading: isUserLoading, isAuthenticated, isOffline, offlineStatus, refreshUser } = useUser();
  const { config, isLoading: isConfigLoading, error: configError, refreshConfig } = useConfig();

  const setupRequired = isSetupRequiredError(configError);
  const apiDown = isApiDownError(configError) || isOffline;
  const isLoading = isUserLoading || isConfigLoading;

  const retryConnection = useCallback(async () => {
    await Promise.all([refreshUser(), refreshConfig()]);
  }, [refreshUser, refreshConfig]);

  useEffect(() => {
    document.title = config?.instance_name?.trim() || 'RAG-System';
  }, [config?.instance_name]);

  useEffect(() => {
    if (apiDown) {
      applyDefaultFavicon();
      return;
    }

    if (setupRequired || config) {
      applyBrandingFavicon();
    }
  }, [apiDown, setupRequired, config]);

  // A page someone cannot open (photos or the chat turned off, the admin
  // pages for anyone else) shows the explorer, and its URL is put back to
  // the explorer's without a new entry. Only once the session and the
  // settings are in: before, nobody looks like an admin.
  const ready = !isLoading && isAuthenticated && Boolean(config);
  const access: TabAccess = {
    isAdmin: Boolean(user?.is_admin),
    photosEnabled: config?.photo_explorer_enabled === true,
    aiEnabled: config?.ai_processing_enabled === true,
  };
  const activeTab: TabId = !ready || isTabAvailable(urlTab, access) ? urlTab : 'explorer';
  const tabIsHere = usePart(tabPages[activeTab]);
  const redirected = ready && activeTab !== urlTab;
  useEffect(() => {
    if (redirected) navigate(tabPath('explorer'), { replace: true });
  }, [redirected]);

  if (apiDown) {
    return (
      <Suspense fallback={<StatusPane tone="loading" filled={false}>{t('common.loading')}</StatusPane>}>
        <BackendOffline onRetry={retryConnection} loading={isLoading} status={isOffline ? offlineStatus : configError?.status ?? null} />
      </Suspense>
    );
  }

  if (setupRequired) {
    return (
      <Suspense fallback={<StatusPane tone="loading" filled={false}>{t('common.loading')}</StatusPane>}>
        <SetupWizard />
      </Suspense>
    );
  }

  if (isLoading) {
    return <StatusPane tone="loading" filled={false}>{t('app.loadingSession')}</StatusPane>;
  }

  if (!isAuthenticated) {
    return (
      <div className={`flex w-full flex-col items-center justify-center h-full text-center ${styles.authScreen}`}>
        <h1 className={`text-primary app-auth-title ${styles.authTitle}`}>{config?.instance_name?.trim() || 'RAG-System'}</h1>
        <p className="text-muted app-auth-subtitle">
          {t('app.authenticating')}
        </p>
      </div>
    );
  }

  const commonProps = {
    onMenuClick: () => setIsSidebarOpen(true)
  };

  const tabLoading = <StatusPane tone="loading" filled={false}>{t('common.loading')}</StatusPane>;
  const pages: Record<TabId, () => ReactNode> = {
    explorer: () => <FileExplorer {...commonProps} />,
    photos: () => <PhotoExplorer {...commonProps} />,
    chat: () => <ChatInterface {...commonProps} followsAddress />,
    dashboard: () => <Dashboard {...commonProps} />,
    logs: () => <LogViewer {...commonProps} />,
    settings: () => <Settings onConfigChange={refreshConfig} {...commonProps} />,
  };

  return (
    <div className="flex w-full h-full overflow-hidden app-shell">
      <Sidebar
        activeTab={activeTab}
        access={access}
        isOpen={isSidebarOpen}
        setIsOpen={setIsSidebarOpen}
      />
      <main className={`flex-1 flex flex-col overflow-hidden app-main ${styles.tabContent}`}>
        <ErrorBoundary label={`tab:${activeTab}`} resetKey={activeTab}>
          {tabIsHere ? (
            <Suspense fallback={tabLoading}>{pages[activeTab]()}</Suspense>
          ) : tabLoading}
        </ErrorBoundary>
      </main>
    </div>
  );
};

const PrivateAppShell = () => {
  return (
    <UserProvider>
      <UserJobsProvider>
        <FileUploadProvider>
          <AppContent />
          <JobMonitoringHost />
        </FileUploadProvider>
      </UserJobsProvider>
    </UserProvider>
  );
};

export default PrivateAppShell;
