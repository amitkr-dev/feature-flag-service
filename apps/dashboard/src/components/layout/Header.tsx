import { Flag, KeyRound, LogOut } from 'lucide-react';
import type { AuthUser, EnvironmentSummary, ProjectSummary } from '../../types/api';

export type ActiveSection = 'flags' | 'api-keys';

interface HeaderProps {
  user: AuthUser;
  projects: ProjectSummary[];
  selectedProjectId: string;
  environments: EnvironmentSummary[];
  selectedEnvironmentId: string;
  activeSection: ActiveSection;
  onSelectProject: (projectId: string) => void;
  onSelectEnvironment: (environmentId: string) => void;
  onNavigate: (section: ActiveSection) => void;
  onLogout: () => void;
}

export function Header({
  user,
  projects,
  selectedProjectId,
  environments,
  selectedEnvironmentId,
  activeSection,
  onSelectProject,
  onSelectEnvironment,
  onNavigate,
  onLogout,
}: HeaderProps) {
  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
              <Flag className="h-4 w-4" />
            </div>
            <span className="text-sm font-semibold tracking-tight text-slate-900 sm:text-base">
              Feature Flags
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="project-switcher">
              Project
            </label>
            <select
              id="project-switcher"
              value={selectedProjectId}
              onChange={(e) => onSelectProject(e.target.value)}
              disabled={projects.length === 0}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-700 focus:border-indigo-500 focus:outline-none"
            >
              {projects.length === 0 ? (
                <option value="">No projects</option>
              ) : (
                projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))
              )}
            </select>

            <label className="sr-only" htmlFor="environment-switcher">
              Environment
            </label>
            <select
              id="environment-switcher"
              value={selectedEnvironmentId}
              onChange={(e) => onSelectEnvironment(e.target.value)}
              disabled={environments.length === 0}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-sm font-medium text-slate-700 focus:border-indigo-500 focus:outline-none"
            >
              {environments.length === 0 ? (
                <option value="">No environments</option>
              ) : (
                environments.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name || env.key} ({env.key})
                  </option>
                ))
              )}
            </select>
          </div>

          <nav className="flex items-center gap-1" aria-label="Primary navigation">
            <button
              type="button"
              onClick={() => onNavigate('flags')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium ${
                activeSection === 'flags'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Flag className="h-4 w-4" />
              Flags
            </button>
            <button
              type="button"
              onClick={() => onNavigate('api-keys')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium ${
                activeSection === 'api-keys'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <KeyRound className="h-4 w-4" />
              API Keys
            </button>
          </nav>
        </div>

        <div className="flex items-center gap-3">
          <span className="hidden text-xs text-slate-500 md:inline">{user.email}</span>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <LogOut className="h-4 w-4" />
            Logout
          </button>
        </div>
      </div>
    </header>
  );
}
