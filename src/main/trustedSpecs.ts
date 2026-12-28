import type { AddNodePackageNodeService } from '../common/node';
import type { ConfigValuesMap } from '../common/nodeConfig';
import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../common/nodeSpec';
import {
  IpcValidationError,
  asArray,
  asConfigValues,
  asId,
  asOptionalString,
  asPlainObject,
  getField,
} from './ipcValidation';
import { getNodeLibrary, getNodePackageLibrary } from './state/nodeLibrary';

/**
 * The renderer names specs by ID. The specs themselves (images, flags,
 * volumes) always come from the library bundled with the app, never from
 * the request, so a compromised page can't run arbitrary containers.
 */

const specIdOf = (spec: unknown, name: string) =>
  asId(typeof spec === 'string' ? spec : getField(spec, 'specId'), name);

export const resolveNodeSpec = (spec: unknown): NodeSpecification => {
  const specId = specIdOf(spec, 'node spec');
  const trusted = getNodeLibrary()?.[specId];
  if (!trusted || !Object.hasOwn(getNodeLibrary(), specId)) {
    throw new IpcValidationError(`Unknown node spec ${specId}.`);
  }
  return structuredClone(trusted);
};

export const resolveNodePackageSpec = (
  spec: unknown,
): NodePackageSpecification => {
  const specId = specIdOf(spec, 'node package spec');
  const library = getNodePackageLibrary();
  if (!library || !Object.hasOwn(library, specId)) {
    throw new IpcValidationError(`Unknown node package spec ${specId}.`);
  }
  return structuredClone(library[specId]);
};

export type AddNodePackageRequest = {
  packageSpec: NodePackageSpecification;
  services: AddNodePackageNodeService[];
  settings: { storageLocation?: string; configValues?: ConfigValuesMap };
};

export const resolveAddNodePackageRequest = (
  nodeSpec: unknown,
  services: unknown,
  settings: unknown,
): AddNodePackageRequest => {
  const packageSpec = resolveNodePackageSpec(nodeSpec);
  const serviceDefinitions = packageSpec.execution?.services ?? [];
  const seenServiceIds = new Set<string>();

  const resolvedServices = asArray(services, 'services').map((service) => {
    asPlainObject(service, 'service');
    const serviceId = asId(getField(service, 'serviceId'), 'service');
    const definition = serviceDefinitions.find(
      (candidate) => candidate.serviceId === serviceId,
    );
    if (!definition || seenServiceIds.has(serviceId)) {
      throw new IpcValidationError(
        `${packageSpec.displayName} has no service ${serviceId}.`,
      );
    }
    seenServiceIds.add(serviceId);
    const spec = resolveNodeSpec(getField(service, 'spec'));
    if (
      !definition.nodeOptions?.some(
        (option) => getOptionSpecId(option) === spec.specId,
      )
    ) {
      throw new IpcValidationError(
        `${spec.displayName} can't be used as ${definition.name}.`,
      );
    }
    return {
      serviceId,
      serviceName: definition.name ?? serviceId,
      spec,
      initialConfigValues: asConfigValues(
        getField(service, 'initialConfigValues'),
      ),
    };
  });

  for (const definition of serviceDefinitions) {
    if (definition.required && !seenServiceIds.has(definition.serviceId)) {
      throw new Error(
        `${packageSpec.displayName} requires ${definition.name ?? definition.serviceId}.`,
      );
    }
  }

  const settingsObject =
    settings === undefined ? {} : asPlainObject(settings, 'settings');
  return {
    packageSpec,
    services: resolvedServices,
    settings: {
      storageLocation: asOptionalString(
        getField(settingsObject, 'storageLocation'),
        'storage location',
      ),
      configValues: asConfigValues(getField(settingsObject, 'configValues')),
    },
  };
};

/** Service node options are spec IDs, or objects naming one. */
const getOptionSpecId = (option: unknown): string | undefined => {
  if (typeof option === 'string') return option;
  const specId = getField(option, 'specId');
  return typeof specId === 'string' ? specId : undefined;
};
