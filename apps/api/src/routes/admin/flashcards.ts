import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  adminCardListSchema,
  bulkCardsBodySchema,
  cardOriginalQuerySchema,
  adminCardSchema,
  adminDeckListSchema,
  adminDeckQuerySchema,
  adminDeckSchema,
  createCardBodySchema,
  createDeckBodySchema,
  deletedSchema,
  flashcardImportBodySchema,
  flashcardImportResultSchema,
  flashcardImportTemplateQuerySchema,
  IMPORT_MAX_BYTES,
  moveCardsBodySchema,
  movedCardsSchema,
  questionFreeBodySchema,
  questionReorderBodySchema,
  questionStatusBodySchema,
  reorderedSchema,
  reorganizeBodySchema,
  reorganizeExportQuerySchema,
  reorganizeResultSchema,
  successEnvelope,
  updateCardBodySchema,
  updateDeckBodySchema,
} from '@plengo/contracts';
import { authOf } from '../../authorization/guards.js';
import { ok } from '../../lib/app-error.js';
import type { Container } from '../../container.js';
import type { AdminActor } from '../../services/structure-service.js';

const idParams = z.object({ id: z.uuid() });
const actor = (request: FastifyRequest): AdminActor => ({ adminId: authOf(request).userId, ip: request.ip });

/** Official decks and cards (spec §13.1, §26.2). Status, free and reorder bodies match questions. */
export function adminFlashcardRoutes(c: Container): FastifyPluginAsyncZod {
  const tags = ['admin-flashcards'];
  const f = c.flashcards;

  return async (app) => {
    app.addHook('onRequest', c.guards.requireAdmin);

    app.get(
      '/decks',
      {
        schema: {
          operationId: 'adminListDecks',
          tags,
          querystring: adminDeckQuerySchema,
          response: { 200: successEnvelope(adminDeckListSchema) },
        },
      },
      async (request) => ok(await f.adminList(request.query)),
    );
    app.get(
      '/flashcards/import/template',
      {
        schema: {
          operationId: 'adminFlashcardImportTemplate',
          description:
            'The flashcard import layout with four example rows, as CSV or XLSX (with an «تعليمات» sheet).',
          tags,
          querystring: flashcardImportTemplateQuerySchema,
        },
      },
      async (request, reply) => {
        const file = c.flashcardImport.template(request.query.format);
        return reply
          .header('content-type', file.contentType)
          .header('content-disposition', `attachment; filename="${file.filename}"`)
          .header('cache-control', 'no-store')
          .send(file.body);
      },
    );
    app.post(
      '/flashcards/import',
      {
        bodyLimit: Math.ceil((IMPORT_MAX_BYTES * 4) / 3) + 256 * 1024,
        schema: {
          operationId: 'adminImportFlashcards',
          description:
            'One row per card; a face is text, an image (file name or https link) or both. A dry run validates and lists the rows; the real run takes the media ids of the faces the admin rendered and uploaded, creates the decks it needs and appends the cards in one transaction. Rows imported before (same content, same deck) are skipped.',
          tags,
          body: flashcardImportBodySchema,
          response: { 200: successEnvelope(flashcardImportResultSchema) },
        },
      },
      async (request) => ok(await c.flashcardImport.importCards(actor(request), request.body)),
    );
    app.get(
      '/flashcards/reorganize/export',
      {
        schema: {
          operationId: 'adminExportFlashcardsForReorganize',
          description:
            "The cards of a subject's general content or a teacher track (optionally one unit), with the units and lessons, as XLSX (sheets «البطاقات», «الهيكل», «تعليمات») or CSV (cards only), in the layout the re-organisation import reads.",
          tags,
          querystring: reorganizeExportQuerySchema,
        },
      },
      async (request, reply) => {
        const file = await c.flashcardReorganize.exportFile(request.query);
        return reply
          .header('content-type', file.contentType)
          .header('content-disposition', `attachment; filename="${file.filename}"`)
          .header('cache-control', 'no-store')
          .send(file.body);
      },
    );
    app.post(
      '/flashcards/reorganize',
      {
        bodyLimit: Math.ceil((IMPORT_MAX_BYTES * 4) / 3) + 256 * 1024,
        schema: {
          operationId: 'adminReorganizeFlashcards',
          description:
            'Imports an edited export of the same scope: renames, new units/lessons/decks, cards moved between decks (ids kept), reorders and `action=delete`. A dry run lists the changes and the row errors; the real run applies everything in one transaction. Rows absent from the file stay as they are.',
          tags,
          body: reorganizeBodySchema,
          response: { 200: successEnvelope(reorganizeResultSchema) },
        },
      },
      async (request) => ok(await c.flashcardReorganize.reorganize(actor(request), request.body)),
    );
    app.post(
      '/cards/move',
      {
        schema: {
          operationId: 'adminMoveCards',
          description:
            'Moves cards of the same subject to the end of another deck. Cards keep their ids (reviews, stars and statistics stay).',
          tags,
          body: moveCardsBodySchema,
          response: { 200: successEnvelope(movedCardsSchema) },
        },
      },
      async (request) => ok(await c.flashcardReorganize.moveCards(actor(request), request.body)),
    );
    app.get(
      '/decks/:id',
      {
        schema: {
          operationId: 'adminGetDeck',
          tags,
          params: idParams,
          response: { 200: successEnvelope(adminDeckSchema) },
        },
      },
      async (request) => ok(await f.adminGet(request.params.id)),
    );
    app.post(
      '/decks',
      {
        schema: {
          operationId: 'adminCreateDeck',
          tags,
          body: createDeckBodySchema,
          response: { 200: successEnvelope(adminDeckSchema) },
        },
      },
      async (request) => ok(await f.createDeck(actor(request), request.body)),
    );
    app.patch(
      '/decks/:id',
      {
        schema: {
          operationId: 'adminUpdateDeck',
          tags,
          params: idParams,
          body: updateDeckBodySchema,
          response: { 200: successEnvelope(adminDeckSchema) },
        },
      },
      async (request) => ok(await f.updateDeck(actor(request), request.params.id, request.body)),
    );
    app.post(
      '/decks/:id/status',
      {
        schema: {
          operationId: 'adminSetDeckStatus',
          tags,
          params: idParams,
          body: questionStatusBodySchema,
          response: { 200: successEnvelope(adminDeckSchema) },
        },
      },
      async (request) => ok(await f.setDeckStatus(actor(request), request.params.id, request.body.status)),
    );
    app.put(
      '/decks/:id/free',
      {
        schema: {
          operationId: 'adminSetDeckFree',
          tags,
          params: idParams,
          body: questionFreeBodySchema,
          response: { 200: successEnvelope(adminDeckSchema) },
        },
      },
      async (request) => ok(await f.setDeckFree(actor(request), request.params.id, request.body.mode)),
    );
    app.post(
      '/decks/reorder',
      {
        schema: {
          operationId: 'adminReorderDecks',
          tags,
          body: questionReorderBodySchema,
          response: { 200: successEnvelope(reorderedSchema) },
        },
      },
      async (request) => ok(await f.reorderDecks(actor(request), request.body.ids)),
    );
    app.delete(
      '/decks/:id',
      {
        schema: {
          operationId: 'adminDeleteDeck',
          tags,
          params: idParams,
          response: { 200: successEnvelope(deletedSchema) },
        },
      },
      async (request) => ok(await f.removeDeck(actor(request), request.params.id)),
    );

    app.get(
      '/decks/:id/cards',
      {
        schema: {
          operationId: 'adminListCards',
          tags,
          params: idParams,
          response: { 200: successEnvelope(adminCardListSchema) },
        },
      },
      async (request) => ok(await f.adminCards(request.params.id)),
    );
    app.post(
      '/decks/:id/cards',
      {
        schema: {
          operationId: 'adminCreateCard',
          tags,
          params: idParams,
          body: createCardBodySchema,
          response: { 200: successEnvelope(adminCardSchema) },
        },
      },
      async (request) => ok(await f.createCard(actor(request), request.params.id, request.body)),
    );
    app.post(
      '/decks/:id/cards/bulk',
      {
        schema: {
          operationId: 'adminBulkCreateCards',
          description: 'Flashcard bulk upload (spec §27): image pairs already uploaded and processed.',
          tags,
          params: idParams,
          body: bulkCardsBodySchema,
          response: { 200: successEnvelope(adminCardListSchema) },
        },
      },
      async (request) => ok(await f.createCards(actor(request), request.params.id, request.body.cards)),
    );
    app.post(
      '/decks/:id/cards/reorder',
      {
        schema: {
          operationId: 'adminReorderCards',
          tags,
          params: idParams,
          body: questionReorderBodySchema,
          response: { 200: successEnvelope(reorderedSchema) },
        },
      },
      async (request) => ok(await f.reorderCards(actor(request), request.params.id, request.body.ids)),
    );
    app.patch(
      '/cards/:id',
      {
        schema: {
          operationId: 'adminUpdateCard',
          tags,
          params: idParams,
          body: updateCardBodySchema,
          response: { 200: successEnvelope(adminCardSchema) },
        },
      },
      async (request) => ok(await f.updateCard(actor(request), request.params.id, request.body)),
    );
    app.get(
      '/cards/:id/original',
      {
        schema: {
          operationId: 'adminCardOriginal',
          description: 'The original image of one card face, for redrawing the deck frame in the admin.',
          tags,
          params: idParams,
          querystring: cardOriginalQuerySchema,
        },
      },
      async (request, reply) => {
        const file = await f.cardOriginal(request.params.id, request.query.face);
        return reply
          .header('content-type', file.contentType)
          .header('cache-control', 'private, no-store')
          .header('x-content-type-options', 'nosniff')
          .send(file.body);
      },
    );
    app.delete(
      '/cards/:id',
      {
        schema: {
          operationId: 'adminDeleteCard',
          tags,
          params: idParams,
          response: { 200: successEnvelope(deletedSchema) },
        },
      },
      async (request) => ok(await f.removeCard(actor(request), request.params.id)),
    );
  };
}
