import { compileManifest, type CompiledManifest } from '../detection';
import { agyManifest } from './agy';
import { claudeManifest } from './claude';

export const bundledManifests: readonly CompiledManifest[] = [claudeManifest, agyManifest].map(compileManifest);
