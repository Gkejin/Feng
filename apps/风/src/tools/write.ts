import { mkdir as fsMkdir, stat as fsStat, writeFile as fsWriteFile } from 'fs/promises';
import { dirname } from 'path';
import { type Static, Type } from 'typebox';
import { truthyOr } from '../utils/text.ts';
import { findTruncationMarker } from './file-content-guard.ts';
import { withFileMutationQueue } from './file-mutation-queue.ts';
import { resolveToCwd } from './path-utils.ts';
import { type TypeBoxAgentTool, wrapToolDefinition } from './tool-definition-wrapper.ts';
import type { ExtensionContext, ToolDefinition } from './types.ts';

const writeSchema = Type.Object({
  path: Type.String({ description: 'Path to the file to write (relative or absolute)' }),
  content: Type.String({ description: 'Content to write to the file' }),
  allowLargeShrink: Type.Optional(
    Type.Boolean({
      description:
        'Explicitly allow overwriting an existing file with content smaller than half the original size. Default: reject and suggest edit.',
    }),
  ),
});

export const writeToolSystemPromptContribution = {
  snippet: 'Create or overwrite files',
  guidelines: ['Use write only for new files or complete rewrites.'],
} as const;

export type WriteToolInput = Static<typeof writeSchema>;

/**
 * Pluggable operations for the write tool.
 * Override these to delegate file writing to remote systems (for example SSH).
 */
export interface WriteOperations {
  /** Write content to a file */
  writeFile: (absolutePath: string, content: string) => Promise<void>;
  /** Create directory recursively */
  mkdir: (dir: string) => Promise<void>;
  /** Existing file size, used only for the large-shrink guard. Missing means skip that guard. */
  stat?: (absolutePath: string) => Promise<{ size: number }>;
}

const defaultWriteOperations: WriteOperations = {
  writeFile: (path, content) => fsWriteFile(path, content, 'utf-8'),
  mkdir: (dir) => fsMkdir(dir, { recursive: true }).then(() => undefined),
  stat: async (path) => ({ size: (await fsStat(path)).size }),
};

function isMissingFileError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return (error as { code?: unknown }).code === 'ENOENT';
}

export interface WriteToolOptions {
  /** Custom operations for file writing. Default: local filesystem */
  operations?: WriteOperations;
}

export function createWriteToolDefinition(
  cwd: string,
  options?: WriteToolOptions,
): ToolDefinition<typeof writeSchema, undefined> {
  const ops = options?.operations ?? defaultWriteOperations;
  return {
    name: 'write',
    label: 'write',
    description:
      "Write content to a file. Creates the file if it doesn't exist, overwrites if it does. Automatically creates parent directories.",
    promptSnippet: writeToolSystemPromptContribution.snippet,
    promptGuidelines: [...writeToolSystemPromptContribution.guidelines],
    parameters: writeSchema,
    constrainedSampling: { type: 'json_schema', strict: 'prefer' },
    async execute(
      _toolCallId,
      {
        path,
        content,
        allowLargeShrink,
      }: { path: string; content: string; allowLargeShrink?: boolean },
      signal?: AbortSignal,
      _onUpdate?,
      ctx?: ExtensionContext,
    ) {
      const absolutePath = resolveToCwd(path, truthyOr(ctx?.cwd, cwd));
      const dir = dirname(absolutePath);
      return withFileMutationQueue(absolutePath, async () => {
        // Do not reject from an abort event listener here: that would release the
        // mutation queue while an in-flight filesystem operation may still finish.
        // Checking signal.aborted after each await observes the same aborts while
        // keeping the queue locked until the current operation has settled.
        const throwIfAborted = (): void => {
          if (signal?.aborted) throw new Error('Operation aborted');
        };

        throwIfAborted();

        const marker = findTruncationMarker(content);
        if (marker) {
          throw new Error(
            `Refusing to write ${path}: tool-output marker at line ${marker.line}, column ${marker.column} (${marker.marker}). Re-read the full content with read's offset before writing; do not paste tool-output hints into files.`,
          );
        }

        if (!allowLargeShrink && ops.stat) {
          let existingSize: number | undefined;
          try {
            existingSize = (await ops.stat(absolutePath)).size;
          } catch (error: unknown) {
            if (!isMissingFileError(error)) {
              throw new Error(`Could not check existing file ${path}: ${String(error)}`, {
                cause: error,
              });
            }
          }
          throwIfAborted();
          const newSize = Buffer.byteLength(content, 'utf-8');
          if (existingSize !== undefined && newSize * 2 < existingSize) {
            throw new Error(
              `Refusing to overwrite ${path}: new content is ${newSize} bytes, less than half of existing ${existingSize} bytes. Use the edit tool for targeted changes, or pass allowLargeShrink: true to allow a deliberate large rewrite.`,
            );
          }
        }

        // Create parent directories if needed.
        await ops.mkdir(dir);
        throwIfAborted();

        // Write the file contents.
        await ops.writeFile(absolutePath, content);
        throwIfAborted();

        return {
          content: [{ type: 'text', text: `Successfully wrote to ${path}` }],
          details: undefined,
        };
      });
    },
  };
}

export function createWriteTool(
  cwd: string,
  options?: WriteToolOptions,
): TypeBoxAgentTool<typeof writeSchema> {
  return wrapToolDefinition(createWriteToolDefinition(cwd, options));
}
