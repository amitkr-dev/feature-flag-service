import { useEffect, useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { EmptyState } from './components/common/EmptyState';
import { ErrorBanner, LoadingSpinner } from './components/common/StatusFeedback';
import { ToastContainer } from './components/common/ToastContainer';
import { Header, type ActiveSection } from './components/layout/Header';
import { useAsyncData } from './hooks/useAsyncData';
import { useAuth } from './hooks/useAuth';
import { useToast } from './hooks/useToast';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { FlagDetailPage } from './pages/FlagDetailPage';
import { FlagsListPage } from './pages/FlagsListPage';
import { LoginPage } from './pages/LoginPage';

export function App() {
  const { api, user, initializing, isAuthenticated, login, logout } = useAuth();
  const { toasts, showToast, dismissToast } = useToast();

  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState('');
  const [section, setSection] = useState<ActiveSection>('flags');
  const [selectedFlagId, setSelectedFlagId] = useState<string | null>(null);
  const [newProjectName, setNewProjectName] = useState('');
  const [creatingProject, setCreatingProject] = useState(false);

  const projectsQuery = useAsyncData(
    () => (isAuthenticated ? api.listProjects() : Promise.resolve({ projects: [] })),
    [api, isAuthenticated],
  );

  const projects = projectsQuery.data?.projects ?? [];

  useEffect(() => {
    if (projects.length > 0 && !projects.some((p) => p.id === selectedProjectId)) {
      setSelectedProjectId(projects[0]!.id);
    }
  }, [projects, selectedProjectId]);

  const environmentsQuery = useAsyncData(
    () =>
      isAuthenticated && selectedProjectId
        ? api.listEnvironments(selectedProjectId)
        : Promise.resolve({ environments: [] }),
    [api, isAuthenticated, selectedProjectId],
  );

  const environments = environmentsQuery.data?.environments ?? [];

  useEffect(() => {
    if (environments.length > 0 && !environments.some((e) => e.id === selectedEnvironmentId)) {
      const devEnv = environments.find((e) => e.key === 'development') ?? environments[0]!;
      setSelectedEnvironmentId(devEnv.id);
    }
  }, [environments, selectedEnvironmentId]);

  const selectedEnvironment =
    environments.find((e) => e.id === selectedEnvironmentId) ?? environments[0];

  const handleCreateFirstProject = async (e: FormEvent) => {
    e.preventDefault();
    if (!newProjectName.trim()) return;
    setCreatingProject(true);
    try {
      const { project } = await api.createProject(newProjectName.trim());
      await api.createEnvironment(project.id, 'development');
      await api.createEnvironment(project.id, 'staging');
      await api.createEnvironment(project.id, 'production');
      setNewProjectName('');
      setSelectedProjectId(project.id);
      await projectsQuery.reload();
      showToast(`Created "${project.name}" with development, staging, and production`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create project', 'error');
    } finally {
      setCreatingProject(false);
    }
  };

  if (initializing) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <LoadingSpinner label="Restoring session..." />
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return (
      <>
        <LoginPage onLogin={login} />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <Header
        user={user}
        projects={projects}
        selectedProjectId={selectedProjectId}
        environments={environments}
        selectedEnvironmentId={selectedEnvironmentId}
        activeSection={section}
        onSelectProject={(projectId) => {
          setSelectedProjectId(projectId);
          setSelectedEnvironmentId('');
          setSelectedFlagId(null);
        }}
        onSelectEnvironment={(envId) => setSelectedEnvironmentId(envId)}
        onNavigate={(nextSection) => {
          setSection(nextSection);
          setSelectedFlagId(null);
        }}
        onLogout={() => void logout()}
      />

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {projectsQuery.loading && projects.length === 0 ? (
          <LoadingSpinner label="Loading workspace..." />
        ) : projectsQuery.error ? (
          <ErrorBanner message={projectsQuery.error} onRetry={() => void projectsQuery.reload()} />
        ) : projects.length === 0 ? (
          <EmptyState
            title="No projects yet"
            description="Create a project with development, staging, and production environments to start managing feature flags."
            action={
              <form onSubmit={handleCreateFirstProject} className="flex flex-wrap gap-2">
                <input
                  type="text"
                  required
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="Project name"
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
                <button
                  type="submit"
                  disabled={creatingProject}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Plus className="h-4 w-4" />
                  {creatingProject ? 'Creating...' : 'Create Project'}
                </button>
              </form>
            }
          />
        ) : environmentsQuery.loading && !selectedEnvironment ? (
          <LoadingSpinner label="Loading environments..." />
        ) : !selectedEnvironment ? (
          <ErrorBanner
            message="This project has no environments configured."
            onRetry={() => void environmentsQuery.reload()}
          />
        ) : section === 'api-keys' ? (
          <ApiKeysPage
            api={api}
            projectId={selectedProjectId}
            environment={selectedEnvironment}
            showToast={showToast}
          />
        ) : selectedFlagId ? (
          <FlagDetailPage
            api={api}
            flagId={selectedFlagId}
            environment={selectedEnvironment}
            onBack={() => setSelectedFlagId(null)}
            showToast={showToast}
          />
        ) : (
          <FlagsListPage
            api={api}
            projectId={selectedProjectId}
            environment={selectedEnvironment}
            onSelectFlag={(flagId) => setSelectedFlagId(flagId)}
            showToast={showToast}
          />
        )}
      </main>

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
