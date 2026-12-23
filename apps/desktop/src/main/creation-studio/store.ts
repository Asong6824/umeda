import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { CreationPickedLocalFile } from '@umeda/maker-shared/creation-studio';
import {
  CreationStudioError,
  CreationStudioStore as SharedCreationStudioStore,
} from '@umeda/maker-shared/creation-store';
import type { LibrarySqlService } from '../umeda-brain/librarySqlService';
import { currentDeviceHint, readBoundImagePreview, statLocalEntity } from './localFiles';

export { CreationStudioError };

export interface CreationStudioStoreDeps {
  databasePath: string;
  sql: Pick<LibrarySqlService, 'open' | 'exec' | 'batch' | 'migrate'>;
  now?: () => number;
  deviceHint?: () => string;
  pickLocalFile?: (mode: 'file' | 'directory') => Promise<CreationPickedLocalFile | null>;
  openLocalPath?: (absPath: string, reveal: boolean) => Promise<boolean>;
}

/**
 * Desktop adapter over the shared CreationStudioStore: wires Node filesystem directory creation,
 * local entity stat/preview helpers, and host hostname hint while keeping SQLite schema & sync
 * logic 100% shared with mobile.
 */
export class CreationStudioStore extends SharedCreationStudioStore {
  constructor(deps: CreationStudioStoreDeps) {
    super({
      ...deps,
      ensureParentDir: () => fs.mkdir(path.dirname(deps.databasePath), { recursive: true }).then(() => undefined),
      randomId: randomUUID,
      deviceHint: deps.deviceHint ?? currentDeviceHint,
      statLocalPath: statLocalEntity,
      readImagePreview: readBoundImagePreview,
    });
  }
}
