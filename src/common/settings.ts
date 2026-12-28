export type ThemeSetting = 'light' | 'dark' | 'auto';

/** App preferences and the OS details the UI shows with them. */
export type Settings = {
  osPlatform?: string;
  osArchitecture?: string;
  osLanguage?: string;
  osCountry?: string;
  appLanguage?: string;
  osIsDarkMode?: boolean;
  appThemeSetting?: ThemeSetting;
  appIsOpenOnStartup?: boolean;
  appIsNotificationsEnabled?: boolean;
  appIsPreReleaseUpdatesEnabled?: boolean;
  appIsDeveloperModeEnabled?: boolean;
};
