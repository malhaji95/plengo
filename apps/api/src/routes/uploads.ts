import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  createUploadBodySchema,
  createUploadResponseSchema,
  fetchedImageSchema,
  imageFetchBodySchema,
  imageFromUrlBodySchema,
  mediaFileSchema,
  successEnvelope,
} from '@plengo/contracts';
import { authOf } from '../authorization/guards.js';
import { ok } from '../lib/app-error.js';
import type { Container } from '../container.js';
import type { UploadActor } from '../services/upload-service.js';

const HOUR = 60 * 60 * 1000;

function actorOf(request: FastifyRequest): UploadActor {
  const auth = authOf(request);
  return { role: auth.role, userId: auth.userId };
}

/**
 * Uploads for students (`/api/v1/uploads`) and admins (`/api/v1/admin/uploads`). The guard decides
 * who the actor is; the service decides which kinds and sizes that actor may upload.
 */
export function uploadRoutes(c: Container, audience: 'student' | 'admin'): FastifyPluginAsyncZod {
  const guard = audience === 'admin' ? c.guards.requireAdmin : c.guards.requireUser;
  const tags = [audience === 'admin' ? 'admin-uploads' : 'uploads'];
  const prefix = audience === 'admin' ? 'admin' : 'student';

  return async (app) => {
    app.addHook('onRequest', guard);

    app.post(
      '/uploads',
      {
        // 60 / hour applies to students only (spec §31): an admin bulk upload of 300 cards needs 600.
        config:
          audience === 'student'
            ? {
                rateLimit: {
                  max: 60,
                  timeWindow: HOUR,
                  keyGenerator: (request: FastifyRequest) => request.auth?.userId ?? request.ip,
                },
              }
            : {},
        schema: {
          operationId: `${prefix}CreateUpload`,
          tags,
          body: createUploadBodySchema,
          response: { 200: successEnvelope(createUploadResponseSchema) },
        },
      },
      async (request) => ok(await c.uploadService.create(actorOf(request), request.body)),
    );

    app.post(
      '/uploads/:id/complete',
      {
        schema: {
          operationId: `${prefix}CompleteUpload`,
          tags,
          params: z.object({ id: z.uuid() }),
          response: { 200: successEnvelope(mediaFileSchema) },
        },
      },
      async (request) => ok(await c.uploadService.complete(actorOf(request), request.params.id)),
    );

    if (audience === 'admin') {
      // Image links in the flashcard import (and anywhere an admin pastes one): the API downloads them.
      const linkLimit = {
        rateLimit: {
          max: 1200,
          timeWindow: HOUR,
          keyGenerator: (request: FastifyRequest) => request.auth?.userId ?? request.ip,
        },
      };
      app.post(
        '/uploads/from-url',
        {
          config: linkLimit,
          schema: {
            operationId: 'adminUploadFromUrl',
            description:
              'Downloads an image from an https link (Google Drive and Dropbox share links are converted) and processes it like an upload. Private, loopback and link-local addresses are refused; at most 3 redirects, 15 s and 10 MB; PNG, JPEG, WebP or GIF by content. Poll GET /uploads/{id} until ready.',
            tags,
            body: imageFromUrlBodySchema,
            response: { 200: successEnvelope(mediaFileSchema) },
          },
        },
        async (request) => ok(await c.uploadService.fromUrl(actorOf(request), request.body)),
      );
      app.post(
        '/uploads/fetch-url',
        {
          config: linkLimit,
          schema: {
            operationId: 'adminFetchImageUrl',
            description:
              'The image behind a link (same rules as from-url), returned base64 and not stored: the admin composes it into a rendered card face.',
            tags,
            body: imageFetchBodySchema,
            response: { 200: successEnvelope(fetchedImageSchema) },
          },
        },
        async (request) => ok(await c.uploadService.fetchUrl(actorOf(request), request.body.url)),
      );
    }

    app.get(
      '/uploads/:id',
      {
        schema: {
          operationId: `${prefix}GetUpload`,
          tags,
          params: z.object({ id: z.uuid() }),
          response: { 200: successEnvelope(mediaFileSchema) },
        },
      },
      async (request) => ok(await c.uploadService.get(actorOf(request), request.params.id)),
    );
  };
}
