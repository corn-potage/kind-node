/**
 * Data of 'update-downloaded':
 * event Event
 * releaseNotes string
 * releaseName string
 * releaseDate Date
 * updateURL string
 */
type UpdateDownloadedData = [Event, string, string, Date, string];

export type AppUpdaterEvents = {
  error: (error: Error, message?: string) => void;
  'checking-for-update': () => void;
  'update-not-available': () => void;
  'update-available': () => void;
  'update-downloaded': (...data: UpdateDownloadedData) => void;
  'download-progress': () => void;
  'update-cancelled': () => void;
};
