import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import i18n from './i18n';
import { useTranslation } from 'react-i18next';
import Sidebar from './components/Sidebar';
import { UserProvider, useUser } from './components/UserContext';
import { applyBrandingFavicon, applyDefaultFavicon } from './utils/favicon';
import { ConversionProvider, useConversion } from './contexts/ConversionContext';
import { ImageUpscaleProvider, useImageUpscale } from './contexts/ImageUpscaleContext';
import { FileUploadProvider, useFileUploadGlobal } from './contexts/FileUploadContext';
import { ConfigProvider, useConfig, type ConfigLoadError } from './contexts/ConfigContext';

const Dashboard = lazy(() => import('./components/Dashboard/Dashboard'));
const FileExplorer = lazy(() => import('./components/FileExplorer/FileExplorer'));
const PhotoExplorer = lazy(() => import('./components/Photos/PhotoExplorer'));
const LogViewer = lazy(() => import('./components/LogViewer/LogViewer'));
const ChatInterface = lazy(() => import('./components/AIChat/AIChat'));
const Settings = lazy(() => import('./components/Settings/Settings'));
const SetupWizard = lazy(() => import('./components/SetupWizard'));
const BackendOffline = lazy(() => import('./components/BackendOffline'));
const JobMonitoringWidget = lazy(() => import('./components/JobMonitoringWidget'));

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
  const { jobs: conversionJobs } = useConversion();
  const { jobs: imageUpscaleJobs } = useImageUpscale();

  const hasJobs = fsJobs.length > 0 || conversionJobs.length > 0 || imageUpscaleJobs.length > 0;
  if (!hasJobs) return null;

  return (
    <Suspense fallback={null}>
      <JobMonitoringWidget />
    </Suspense>
  );
};

const AppContent = () => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState('explorer');
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const { user, isLoading: isUserLoading, isAuthenticated, isOffline, refreshUser } = useUser();
  const { config, isLoading: isConfigLoading, error: configError, refreshConfig } = useConfig();

  useEffect(() => {
    let frame = 0;

    const updateViewportHeight = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const height = window.visualViewport?.height || window.innerHeight;
        document.documentElement.style.setProperty('--app-viewport-height', `${height}px`);
        frame = 0;
      });
    };

    updateViewportHeight();
    window.addEventListener('resize', updateViewportHeight);
    window.addEventListener('orientationchange', updateViewportHeight);
    window.visualViewport?.addEventListener('resize', updateViewportHeight);

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', updateViewportHeight);
      window.removeEventListener('orientationchange', updateViewportHeight);
      window.visualViewport?.removeEventListener('resize', updateViewportHeight);
      document.documentElement.style.removeProperty('--app-viewport-height');
    };
  }, []);

  const setupRequired = isSetupRequiredError(configError);
  const apiDown = isApiDownError(configError) || isOffline;
  const isLoading = isUserLoading || isConfigLoading;

  const retryConnection = useCallback(async () => {
    await Promise.all([refreshUser(), refreshConfig()]);
  }, [refreshUser, refreshConfig]);

  useEffect(() => {
    const handleLangChange = (lng: string) => {
      document.documentElement.lang = lng;
    };

    i18n.on('languageChanged', handleLangChange);
    document.documentElement.lang = i18n.language;

    if (config?.default_language && !localStorage.getItem('i18nextLng')) {
      i18n.changeLanguage(config.default_language);
    }

    return () => {
      i18n.off('languageChanged', handleLangChange);
    };
  }, [config?.default_language]);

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

  useEffect(() => {
    if (activeTab === 'photos' && config?.photo_explorer_enabled === false) {
      setActiveTab('explorer');
    }
  }, [activeTab, config?.photo_explorer_enabled]);

  if (apiDown) {
    return (
      <Suspense fallback={<div className="p-6 text-muted">{t('common.loading')}</div>}>
        <BackendOffline onRetry={retryConnection} loading={isLoading} />
      </Suspense>
    );
  }

  if (setupRequired) {
    return (
      <Suspense fallback={<div className="p-6 text-muted">{t('common.loading')}</div>}>
        <SetupWizard />
      </Suspense>
    );
  }

  if (isLoading) {
    return <div className="p-6 text-muted">{t('app.loadingSession', { defaultValue: 'Loading session...' })}</div>;
  }

  if (!isAuthenticated) {
    return (
      <div className="flex w-full flex-col items-center justify-center h-full text-center gap-6">
        <h1 className="text-primary mb-2 app-auth-title">{config?.instance_name?.trim() || 'RAG-System'}</h1>
        <p className="text-muted app-auth-subtitle">
          {t('app.authenticating', { defaultValue: 'Authenticating...' })}
        </p>
      </div>
    );
  }

  const commonProps = {
    onMenuClick: () => setIsSidebarOpen(true)
  };

  const renderContent = () => {
    switch (activeTab) {
      case 'dashboard':
        return user?.is_admin ? <Dashboard {...commonProps} /> : <FileExplorer {...commonProps} />;
      case 'explorer':
        return <FileExplorer {...commonProps} />;
      case 'photos':
        return config?.photo_explorer_enabled ? <PhotoExplorer {...commonProps} /> : <FileExplorer {...commonProps} />;
      case 'logs':
        return user?.is_admin ? <LogViewer {...commonProps} /> : <FileExplorer {...commonProps} />;
      case 'chat':
        return config?.ai_processing_enabled ? <ChatInterface onNavigate={setActiveTab} {...commonProps} /> : <FileExplorer {...commonProps} />;
      case 'settings':
        return <Settings onConfigChange={refreshConfig} onNavigate={setActiveTab} {...commonProps} />;
      default:
        return <FileExplorer {...commonProps} />;
    }
  };

  return (
    <div className="flex w-full h-full overflow-hidden app-shell">
      <Sidebar
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        isOpen={isSidebarOpen}
        setIsOpen={setIsSidebarOpen}
      />
      <main className="flex-1 p-6 flex flex-col overflow-hidden app-main">
        <Suspense fallback={<div className="p-6 text-muted">{t('common.loading')}</div>}>
          {renderContent()}
        </Suspense>
      </main>
    </div>
  );
};

const PrivateAppShell = () => {
  return (
    <ConfigProvider>
      <UserProvider>
        <ConversionProvider>
          <ImageUpscaleProvider>
            <FileUploadProvider>
              <AppContent />
              <JobMonitoringHost />
            </FileUploadProvider>
          </ImageUpscaleProvider>
        </ConversionProvider>
      </UserProvider>
    </ConfigProvider>
  );
};

export default PrivateAppShell;
