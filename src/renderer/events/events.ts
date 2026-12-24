export type NNEvent =
  | 'OpenApp'
  | 'AddNode'
  | 'AddNodePackage'
  | 'RemoveNodePackage'
  | 'InstalledPodman'
  | 'OpenAddNodeModal'
  | 'UpdatedKindNode'
  | 'UserCheckForUpdateNN'
  | 'DisablePreReleaseUpdates'
  | 'EnablePreReleaseUpdates'
  | 'DisableEventReporting'
  | 'EnableEventReporting';
