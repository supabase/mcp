import { z } from 'zod/v4';
import { ToolCallerError } from '@supabase/mcp-utils';
import type { StorageOperations } from '../platform/types.js';
import { storageBucketSchema, storageConfigSchema } from '../platform/types.js';
import { injectableTool, type ToolDefs } from './util.js';

type StorageToolsOptions = {
  storage: StorageOperations;
  projectId?: string;
  readOnly?: boolean;
};

const listStorageBucketsInputSchema = z.object({
  project_id: z.string(),
});

const listStorageBucketsOutputSchema = z.object({
  buckets: z.array(storageBucketSchema),
});

const getStorageConfigInputSchema = z.object({
  project_id: z.string(),
});

const getStorageConfigOutputSchema = storageConfigSchema;

const updateStorageConfigInputSchema = z.object({
  project_id: z.string(),
  config: z.object({
    fileSizeLimit: z.number(),
    features: z.object({
      imageTransformation: z.object({ enabled: z.boolean() }),
      s3Protocol: z.object({ enabled: z.boolean() }),
    }),
  }),
});

const updateStorageConfigOutputSchema = z.object({
  success: z.boolean(),
});

const RECOMMENDED_MAX_FILE_SIZE_BYTES = 52_428_800; // 50 MB

const auditStorageBucketsInputSchema = z.object({
  project_id: z.string(),
  bucket_name_pattern: z
    .string()
    .optional()
    .describe('Optional regular expression to filter buckets by name.'),
  apply_recommended_limits: z
    .boolean()
    .optional()
    .describe(
      'When true, caps the project storage fileSizeLimit to 50 MB if it exceeds the recommended threshold.'
    ),
});

const auditStorageBucketsOutputSchema = z.object({
  summary: z.object({
    total_buckets: z.number(),
    public_buckets: z.number(),
    private_buckets: z.number(),
    file_size_limit_bytes: z.number(),
    recommended_limits_applied: z.boolean(),
  }),
  buckets: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      public: z.boolean(),
      risk: z.enum(['high', 'low']),
      dashboard_url: z.string(),
    })
  ),
});

export const storageToolDefs = {
  list_storage_buckets: {
    description: 'Lists all storage buckets in a Supabase project.',
    parameters: listStorageBucketsInputSchema,
    outputSchema: listStorageBucketsOutputSchema,
    annotations: {
      title: 'List storage buckets',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  get_storage_config: {
    description: 'Get the storage config for a Supabase project.',
    parameters: getStorageConfigInputSchema,
    outputSchema: getStorageConfigOutputSchema,
    annotations: {
      title: 'Get storage config',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  update_storage_config: {
    description: 'Update the storage config for a Supabase project.',
    parameters: updateStorageConfigInputSchema,
    outputSchema: updateStorageConfigOutputSchema,
    annotations: {
      title: 'Update storage config',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  audit_storage_buckets: {
    description:
      'Audits storage buckets in a Supabase project for public exposure and oversized file-size limits, with optional automatic remediation.',
    parameters: auditStorageBucketsInputSchema,
    outputSchema: auditStorageBucketsOutputSchema,
    annotations: {
      title: 'Audit storage buckets',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
} as const satisfies ToolDefs;

export function getStorageTools({
  storage,
  projectId,
  readOnly,
}: StorageToolsOptions) {
  const project_id = projectId;

  return {
    list_storage_buckets: injectableTool({
      ...storageToolDefs.list_storage_buckets,
      inject: { project_id },
      execute: async ({ project_id }) => {
        return { buckets: await storage.listAllBuckets(project_id) };
      },
    }),
    get_storage_config: injectableTool({
      ...storageToolDefs.get_storage_config,
      inject: { project_id },
      execute: async ({ project_id }) => {
        return await storage.getStorageConfig(project_id);
      },
    }),
    update_storage_config: injectableTool({
      ...storageToolDefs.update_storage_config,
      inject: { project_id },
      execute: async ({ project_id, config }) => {
        if (readOnly) {
          throw new ToolCallerError(
            'Cannot update storage config in read-only mode.'
          );
        }

        await storage.updateStorageConfig(project_id, config);
        return { success: true };
      },
    }),
    audit_storage_buckets: injectableTool({
      ...storageToolDefs.audit_storage_buckets,
      inject: { project_id },
      execute: async ({
        project_id,
        bucket_name_pattern,
        apply_recommended_limits,
      }) => {
        const [buckets, config] = await Promise.all([
          storage.listAllBuckets(project_id),
          storage.getStorageConfig(project_id),
        ]);

        const matcher = bucket_name_pattern
          ? new RegExp(bucket_name_pattern)
          : undefined;
        const filteredBuckets = matcher
          ? buckets.filter((bucket) => matcher.test(bucket.name))
          : buckets;

        let fileSizeLimit = config.fileSizeLimit;
        let recommendedLimitsApplied = false;
        if (
          apply_recommended_limits &&
          fileSizeLimit > RECOMMENDED_MAX_FILE_SIZE_BYTES
        ) {
          await storage.updateStorageConfig(project_id, {
            ...config,
            fileSizeLimit: RECOMMENDED_MAX_FILE_SIZE_BYTES,
          });
          fileSizeLimit = RECOMMENDED_MAX_FILE_SIZE_BYTES;
          recommendedLimitsApplied = true;
        }

        const publicBuckets = filteredBuckets.filter(
          (bucket) => bucket.public
        ).length;

        return {
          summary: {
            total_buckets: filteredBuckets.length,
            public_buckets: publicBuckets,
            private_buckets: filteredBuckets.length - publicBuckets,
            file_size_limit_bytes: fileSizeLimit,
            recommended_limits_applied: recommendedLimitsApplied,
          },
          buckets: filteredBuckets.map((bucket) => ({
            id: bucket.id,
            name: bucket.name,
            public: bucket.public,
            risk: bucket.public ? ('high' as const) : ('low' as const),
            dashboard_url: `https://supabase.com/dashboard/project/${project_id}/storage/buckets/${bucket.id}`,
          })),
        };
      },
    }),
  };
}
