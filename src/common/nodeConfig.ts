import {
  appendValueToPrefix,
  quoteArgForDisplay,
  splitCliInput,
  splitTrustedArgs,
  unwrapShellQuotes,
} from './commandArgs';
import type { ServiceConfigs } from './nodePackageConfig';

export const FilePathControlType = 'filePath';
export type FilePathControl = {
  type: 'filePath';
  // Should only be used by node packages
  serviceConfigs?: ServiceConfigs;
};
export type TextControl = {
  type: 'text';
  // Should only be used by node packages
  serviceConfigs?: ServiceConfigs;
};
export type SelectTranslation = {
  value: string;
  config?: string;

  // Only used for sync modes for now
  info?: string;
  // Should only be used by node packages
  serviceConfigs?: ServiceConfigs;
};
export type SelectControl = {
  type: 'select/single';
  controlTranslations: SelectTranslation[];
};
export type MultiSelectControl = {
  type: 'select/multiple';
  controlTranslations: SelectTranslation[];
};
export type ConfigTranslationControl =
  | FilePathControl
  | SelectControl
  | MultiSelectControl
  | TextControl;

export type ConfigValue = string | string[] | undefined;

export type ConfigTranslationAddNodeFlow = 'required' | 'advanced';

export type ConfigTranslation = {
  displayName: string;
  uiControl: ConfigTranslationControl;
  category?: string;
  cliConfigPrefix?: string | string[];
  valuesJoinStr?: string;
  valuesWrapChar?: string;
  defaultValue?: ConfigValue;
  kindNodeDefaultValue?: ConfigValue;
  documentation?: string;
  infoDescription?: string;
  warning?: string;
  addNodeFlow?: ConfigTranslationAddNodeFlow;
  initCommandConfig?: boolean;
  hideFromUserAfterStart?: boolean;
  isEnvVariable?: boolean;
};

export type ConfigKey = string;
export type ConfigValuesMap = Record<ConfigKey, ConfigValue>;
export type ConfigTranslationMap = Record<ConfigKey, ConfigTranslation>;

/** A setting with one value. Undefined when it is unset or holds a list. */
export const getConfigString = (
  values: ConfigValuesMap | undefined,
  key: ConfigKey,
): string | undefined => {
  const value = values?.[key];
  return typeof value === 'string' ? value : undefined;
};

/** The Ethereum network a node or package runs on. */
export const getNetwork = (values: ConfigValuesMap | undefined): string =>
  getConfigString(values, 'network') ?? 'Mainnet';
/**
 * Returns cli config for the node config values using the config
 * translations provide in the node spec
 * @param configValue
 * @param controlTranslations
 * @returns
 */
const getConfigFromValue = (
  configValue: string | string[],
  controlTranslations: SelectTranslation[],
) => {
  const matchedControlTranslations = controlTranslations.filter((option) => {
    return (
      ((Array.isArray(configValue) && configValue.includes(option.value)) ||
        configValue === option.value) &&
      option.config !== undefined
    );
  });
  return matchedControlTranslations.map((option) => option.config);
};

type BuildCliConfigOptions = {
  configValuesMap: ConfigValuesMap;
  configTranslationMap?: ConfigTranslationMap;
  excludeConfigKeys?: string[];
  isBuildingEnvInput?: boolean;
};

/**
 * Builds process arguments for the node config values using the config
 * translations in the node spec. Flags and select options come from the
 * bundled spec and are split into arguments; values the user typed or chose
 * (text, file paths) stay a single argument. Only the additional CLI field
 * accepts a list of user arguments.
 *
 * Exclude config keys is used when starting a node with podman to avoid the
 * dataDir key, because the dataDir is used for the container volume mount.
 */
export const buildCliArgs = ({
  configValuesMap,
  configTranslationMap,
  excludeConfigKeys,
  isBuildingEnvInput,
}: BuildCliConfigOptions): string[] => {
  if (!configTranslationMap) return [];
  const args: string[] = [];
  for (const configKey of Object.keys(configValuesMap)) {
    const configValue = configValuesMap[configKey];
    const configTranslation: ConfigTranslation =
      configTranslationMap[configKey];

    // Only include env vars if building env input, ignore env vars if building cli input
    if (
      excludeConfigKeys?.includes(configKey) ||
      !configTranslation ||
      !configValue ||
      Boolean(isBuildingEnvInput) !== Boolean(configTranslation.isEnvVariable)
    ) {
      continue;
    }

    const prefixes = Array.isArray(configTranslation.cliConfigPrefix)
      ? configTranslation.cliConfigPrefix
      : [configTranslation.cliConfigPrefix ?? ''];
    const [firstPrefix, ...otherPrefixes] = prefixes;
    let currentArgs: string[] = [];
    const { uiControl } = configTranslation;

    if (uiControl.type === 'select/multiple') {
      // Options come from the bundled spec, so they are trusted text.
      const joinStr = configTranslation.valuesJoinStr ?? ',';
      const joined = getConfigFromValue(
        configValue,
        uiControl.controlTranslations,
      ).join(joinStr);
      currentArgs = splitTrustedArgs(`${firstPrefix}${joined}`);
    } else if (typeof configValue === 'string') {
      if (configKey === 'cliInput') {
        currentArgs = splitCliInput(configValue);
      } else if (uiControl.type === 'select/single') {
        const cliConfigs = getConfigFromValue(
          configValue,
          uiControl.controlTranslations,
        );
        if (cliConfigs.length > 0) {
          const preset = cliConfigs[0];
          const selected =
            configKey === 'network' && configValuesMap.checkpointSyncUrl
              ? preset.replace(
                  /\s+--(?:checkpoint-sync-url|checkpointSyncUrl|genesis-beacon-api-url)(?:=|\s+)\S+/gu,
                  '',
                )
              : preset;
          currentArgs = splitTrustedArgs(`${firstPrefix}${selected}`);
        } else {
          console.error(
            `Unable to add config value during buildCliArgs. No configs found for ${configValue}`,
          );
          continue;
        }
      } else {
        currentArgs = appendValueToPrefix(
          firstPrefix,
          unwrapShellQuotes(configValue),
        );
      }
    } else {
      console.error(
        `Unable to add config value during buildCliArgs. Encountered unknown value type for value ${configValue}`,
      );
      continue;
    }

    for (const prefix of otherPrefixes) {
      currentArgs.push(
        ...appendValueToPrefix(prefix, unwrapShellQuotes(String(configValue))),
      );
    }

    // each env var needs to be prefixed with -e for podman/docker
    if (isBuildingEnvInput) {
      args.push('-e', currentArgs.join(' '));
    } else {
      args.push(...currentArgs);
    }
  }
  return args;
};

/**
 * Shell-quoted form of buildCliArgs, for display and the legacy Docker code.
 */
export const buildCliConfig = (options: BuildCliConfigOptions): string =>
  buildCliArgs(options).map(quoteArgForDisplay).join(' ');

/** Turns the user's comma-separated `KEY=value` list into `-e` arguments. */
export const buildEnvArgs = (input: string | undefined): string[] => {
  if (!input) return [];
  return input
    .split(',')
    .map((pair) => pair.trim())
    .filter(Boolean)
    .flatMap((pair) => ['-e', pair]);
};

export const buildEnvInput = (input: string) =>
  buildEnvArgs(input).map(quoteArgForDisplay).join(' ');
