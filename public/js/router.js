export const VIEW_STORAGE_KEY = 'storyboard:last-view';
export const PROJECT_STORAGE_KEY = 'storyboard:last-project-id';
const HISTORY_STATE_APP = 'storyboard-app';
const PROJECT_PATH_PATTERN = /^\/project\/(\d+)\/?$/;
const isProjectView = (v) => v === 'editor' || v === 'rundown';

export function normalizeProjectId(projectIdLike) {
    const value = Number(projectIdLike);
    return Number.isInteger(value) && value > 0 ? value : null;
}

function buildRouteUrl(route) {
    const params = new URLSearchParams(window.location.search);
    params.delete('view');
    params.delete('project');
    if (route.view === 'rundown') params.set('view', 'rundown');
    const query = params.toString();
    const projectId = normalizeProjectId(route.projectId);
    const pathname = isProjectView(route.view) && projectId ? `/project/${projectId}` : '/';
    return `${pathname}${query ? `?${query}` : ''}${window.location.hash}`;
}

export function resolveRouteFromHistoryState(state) {
    if (!state || state.app !== HISTORY_STATE_APP) return null;
    const projectId = isProjectView(state.view) ? normalizeProjectId(state.projectId) : null;
    return projectId ? { view: state.view, projectId } : { view: 'home' };
}

export function resolveRouteFromLocation() {
    const match = window.location.pathname.match(PROJECT_PATH_PATTERN);
    const projectId = match ? normalizeProjectId(match[1]) : null;
    if (!projectId) return { view: 'home' };
    const view = new URLSearchParams(window.location.search).get('view') === 'rundown' ? 'rundown' : 'editor';
    return { view, projectId };
}

export function syncBrowserHistory(route, replaceHistory = false) {
    const projectId = route && isProjectView(route.view) ? normalizeProjectId(route.projectId) : null;
    if (route && isProjectView(route.view) && !projectId) return;
    const targetRoute = projectId ? { view: route.view, projectId } : { view: 'home' };

    const nextUrl = buildRouteUrl(targetRoute);
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const nextState = { app: HISTORY_STATE_APP, ...targetRoute };
    const currentState = window.history.state;
    const sameState = currentState?.app === HISTORY_STATE_APP
        && currentState.view === nextState.view
        && normalizeProjectId(currentState.projectId) === projectId;

    if (!replaceHistory && sameState && currentUrl === nextUrl) return;
    window.history[replaceHistory || currentUrl === nextUrl ? 'replaceState' : 'pushState'](nextState, '', nextUrl);
}
