import type { Meta, StoryObj } from '@storybook/react-vite';

import besu from '../../common/NodeSpecs/besu/besu-v1.0.0.json';
import erigon from '../../common/NodeSpecs/erigon/erigon-v1.0.0.json';
import ethereum from '../../common/NodeSpecs/ethereum/ethereum-v1.0.0.json';
import geth from '../../common/NodeSpecs/geth/geth-v1.0.0.json';
import lighthouse from '../../common/NodeSpecs/lighthouse/lighthouse-v1.0.0.json';
import lodestar from '../../common/NodeSpecs/lodestar/lodestar-v1.0.0.json';
import nethermind from '../../common/NodeSpecs/nethermind/nethermind-v1.0.0.json';
import nimbus from '../../common/NodeSpecs/nimbus/nimbus-v1.0.0.json';
import prysm from '../../common/NodeSpecs/prysm/prysm-v1.0.0.json';
import reth from '../../common/NodeSpecs/reth/reth-v1.0.0.json';
import teku from '../../common/NodeSpecs/teku/teku-v1.0.0.json';
import type {
  NodePackageSpecification,
  NodeSpecification,
} from '../../common/nodeSpec';
import AddNodeConfiguration from '../../renderer/Presentational/AddNodeConfiguration/AddNodeConfiguration';

const clientSpecs = [
  besu,
  erigon,
  geth,
  nethermind,
  reth,
  lighthouse,
  lodestar,
  nimbus,
  prysm,
  teku,
] as NodeSpecification[];

const nodeLibrary = Object.fromEntries(
  clientSpecs.map((spec) => [spec.specId, spec]),
);

const ethereumSpec = ethereum as NodePackageSpecification;

export default {
  title: 'Presentational/AddNodeConfiguration',
  component: AddNodeConfiguration,
} as Meta<typeof AddNodeConfiguration>;

export const Primary: StoryObj<typeof AddNodeConfiguration> = {
  args: {
    nodeId: ethereumSpec.specId,
    nodePackageLibrary: { [ethereumSpec.specId]: ethereumSpec },
    nodeLibrary,
    storageDetails: {
      folderPath: '/home/user/KindNode/nodes',
      freeStorageGBs: 765,
    },
    tempConfigValues: {},
    onChange: (newValue) => console.log(newValue),
    disableSaveButton: () => {},
    setTemporaryClientConfigValues: () => {},
  },
};
