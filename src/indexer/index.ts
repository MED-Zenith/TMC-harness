export * from './repoIndexer.js';
export { scanFiles } from './fileScanner.js';
export * from '../aliases/aliasTypes.js';
export { createAliasRegistry, getOrCreateFileAlias, getOrCreateSymbolAlias } from '../aliases/aliasRegistry.js';
export { loadAliasRegistry, saveAliasRegistry } from '../aliases/persist.js';
export * from './agentAliasTypes.js';
export { buildAgentRegistry, buildRepoIndexText, letterAlias } from './agentAliasBuilder.js';
export {
  loadAgentAliasRegistry,
  saveAgentAliasRegistry,
  saveAgentNodeRegistry,
  saveAgentRepoIndex,
  saveAgentRepoIndexText,
} from './agentAliasStorage.js';
export { generateTmcRepoMap } from './tmcRepoMap.js';
