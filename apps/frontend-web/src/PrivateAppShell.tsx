import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import i18n from './i18n';
import { useTranslation } from 'react-i18next';
import Sidebar from './components/Sidebar';
import { UserProvider } from './components/UserProvider';
import { useUser } from './components/UserContext';
import { applyBrandingFavicon, applyDefaultFavicon } from './utils/favicon';
import { ConversionProvider } from './contexts/ConversionProvider';
import { useConversion } from './contexts/ConversionContext';
import { ImageUpscaleProvider } from './contexts/ImageUpscaleProvider';
import { useImageUpscale } from './contexts/ImageUpscaleContext';
import { FileUploadProvider } from './contexts/FileUploadProvider';
import { useFileUploadGlobal } from './contexts/FileUploadContext';
import { ConfigProvider } from './contexts/ConfigProvider';
import { useConfig, type ConfigLoadError } from './contexts/ConfigContext';
import ErrorBoundary from './components/common/ErrorBoundary';

const Dashboard = lazy(() => import('./components/Dashboard/Dashboard'));
const FileExplorer = lazy(() => import('./components/FileExplorer/FileExplorer'));
const PhotoExplorer = lazy(() => import('./components/Photos/PhotoExplorer'));
const LogViewer = lazy(() => import('./components/LogViewer/LogViewer'));
const ChatInterface = lazy(() => import('./components/AIChat/AIChat'));
const Settings = lazy(() => import('./components/Settings/Settings'));
const SetupWizard = lazy(() => import('./components/SetupWizard'));
const BackendOffline = lazy(() => import('./components/BackendOffline'));
const JobMonitoringWidget = lazy(() => import('./components/JobMonitoringWidget'));

// URL パスの先頭セグメントとタブを対応させる (例: /photos -> photos タブ)。
// 一致しないパス ('/' を含む) はエクスプローラーにフォールバックする。
const TAB_KEYS = ['dashboard', 'explorer', 'photos', 'logs', 'chat', 'settings'];

const tabFromLocation = () => {
  const segment = window.location.pathname.split('/')[1]?.toLowerCase() ?? '';
  return TAB_KEYS.includes(segment) ? segment : 'explorer';
};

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
  const [activeTab, setActiveTab] = useState(tabFromLocation);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  // タブ切り替えを URL パスに反映する。タブ固有のクエリ (?file=, ?photo= など) は
  // 切り替え時に持ち越さない。
  const navigateToTab = useCallback((tab: string, options?: { replace?: boolean }) => {
    setActiveTab(tab);
    // 既に同じタブの URL にいる場合はクエリ (?photo= など) を消さないよう触らない
    if (tabFromLocation() === tab && !options?.replace) return;
    const path = `/${tab}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (current === path) return;
    if (options?.replace) {
      window.history.replaceState(null, '', path);
    } else {
      window.history.pushState(null, '', path);
    }
  }, []);

  // ブラウザの戻る/進むでタブを追従させる
  useEffect(() => {
    const onPopState = () => setActiveTab(tabFromLocation());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);
  const { user, isLoading: isUserLoading, isAuthenticated, isOffline, refreshUser } = useUser();
  const { config, isLoading: isConfigLoading, error: configError, refreshConfig } = useConfig();

  useEffect(() => {
    let frame = 0;

    const updateViewportMetrics = () => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const viewport = window.visualViewport;
        const height = viewport?.height || window.innerHeight;
        const width = viewport?.width || window.innerWidth;
        const top = viewport?.offsetTop || 0;
        const left = viewport?.offsetLeft || 0;
        document.documentElement.style.setProperty('--app-viewport-height', `${height}px`);
        document.documentElement.style.setProperty('--app-viewport-width', `${width}px`);
        document.documentElement.style.setProperty('--app-viewport-top', `${top}px`);
        document.documentElement.style.setProperty('--app-viewport-left', `${left}px`);
        frame = 0;
      });
    };

    updateViewportMetrics();
    window.addEventListener('resize', updateViewportMetrics);
    window.addEventListener('orientationchange', updateViewportMetrics);
    window.visualViewport?.addEventListener('resize', updateViewportMetrics);
    window.visualViewport?.addEventListener('scroll', updateViewportMetrics);

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', updateViewportMetrics);
      window.removeEventListener('orientationchange', updateViewportMetrics);
      window.visualViewport?.removeEventListener('resize', updateViewportMetrics);
      window.visualViewport?.removeEventListener('scroll', updateViewportMetrics);
      document.documentElement.style.removeProperty('--app-viewport-height');
      document.documentElement.style.removeProperty('--app-viewport-width');
      document.documentElement.style.removeProperty('--app-viewport-top');
      document.documentElement.style.removeProperty('--app-viewport-left');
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

  // 写真エクスプローラーが無効なら photos タブからエクスプローラーへ退避する。
  // タブ状態はレンダー中に補正し (React の「props 変化時の state 調整」パターン)、
  // URL の書き換えだけを下の effect に残す。条件は補正後に成立しなくなるのでループしない。
  const photosDisabled = config?.photo_explorer_enabled === false;
  if (activeTab === 'photos' && photosDisabled) {
    setActiveTab('explorer');
  }

  // 上の補正でタブが explorer に確定した後、URL がまだ /photos を指していれば
  // 履歴を積まずに置き換える (navigateToTab('explorer', { replace: true }) と同じ結果)。
  // 依存配列は持たせない: 補正前の 'photos' は commit されないので、直前の commit も
  // explorer だった場合 (戻るボタンで /photos に来た等) は [activeTab, photosDisabled] の
  // 比較では変化として見えず、URL だけが /photos のまま残る。毎 commit で確かめる方が
  // 安全で、コストは比較 3 回と pathname の読み取りだけ。
  useEffect(() => {
    if (photosDisabled && activeTab === 'explorer' && tabFromLocation() === 'photos') {
      window.history.replaceState(null, '', '/explorer');
    }
  });

  if (apiDown) {
    return (
      <Suspense fallback={<div className="ui-loading-note">{t('common.loading')}</div>}>
        <BackendOffline onRetry={retryConnection} loading={isLoading} />
      </Suspense>
    );
  }

  if (setupRequired) {
    return (
      <Suspense fallback={<div className="ui-loading-note">{t('common.loading')}</div>}>
        <SetupWizard />
      </Suspense>
    );
  }

  if (isLoading) {
    return <div className="ui-loading-note">{t('app.loadingSession', { defaultValue: 'Loading session...' })}</div>;
  }

  if (!isAuthenticated) {
    return (
      <div className="flex w-full flex-col items-center justify-center h-full text-center" style={{ gap: 'var(--space-8)' }}>
        <h1 className="text-primary app-auth-title" style={{ marginBottom: 'var(--space-4)' }}>{config?.instance_name?.trim() || 'RAG-System'}</h1>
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
        return config?.ai_processing_enabled ? <ChatInterface onNavigate={navigateToTab} {...commonProps} /> : <FileExplorer {...commonProps} />;
      case 'settings':
        return <Settings onConfigChange={refreshConfig} onNavigate={navigateToTab} {...commonProps} />;
      default:
        return <FileExplorer {...commonProps} />;
    }
  };

  return (
    <div className="flex w-full h-full overflow-hidden app-shell">
      <Sidebar
        activeTab={activeTab}
        setActiveTab={navigateToTab}
        isOpen={isSidebarOpen}
        setIsOpen={setIsSidebarOpen}
      />
      <main className="flex-1 flex flex-col overflow-hidden app-main" style={{ minWidth: 0, minHeight: 0 }}>
        <ErrorBoundary label={`tab:${activeTab}`} resetKey={activeTab}>
          <Suspense fallback={<div className="ui-loading-note">{t('common.loading')}</div>}>
            {renderContent()}
          </Suspense>
        </ErrorBoundary>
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
