export const STORAGE_KEYS = {
  isAuthenticated: 'isAuthenticated',
  user: 'user',
  accessToken: 'access_token',
  activeSeasonId: 'activeSeasonId',
  activeTeamId: 'activeTeamId',
  // Bump the version when the cached shape changes, or old data is parsed as the new shape.
  seasonsCache: 'cache:seasons:v1',
  teamsCache: 'cache:teams:v3',
  accessibleTeamsCache: 'cache:accessible-teams:v1',
  // The season of a shared team; it is not in the coach's own season list.
  guestSeason: 'guest-season',
  sidebarCollapsed: 'sidebar-collapsed',
  navCollapsedGroups: 'nav-collapsed-groups',
  theme: 'theme',
  libraryShowPersonal: 'library-show-personal',
  calendarHiddenTeams: 'calendar-hidden-teams',
} as const;

// Everything that belongs to the signed-in account; left behind, it leaks to the next login.
export const SESSION_KEYS = [
  STORAGE_KEYS.isAuthenticated,
  STORAGE_KEYS.user,
  STORAGE_KEYS.accessToken,
  STORAGE_KEYS.activeSeasonId,
  STORAGE_KEYS.activeTeamId,
  STORAGE_KEYS.seasonsCache,
  STORAGE_KEYS.teamsCache,
  STORAGE_KEYS.accessibleTeamsCache,
  STORAGE_KEYS.guestSeason,
  STORAGE_KEYS.calendarHiddenTeams,
  'cache:teams:v1', // pre-seasonId team cache; still in browsers that last ran an older build
  'cache:teams:v2', // pre-isOwner team cache
] as const;
