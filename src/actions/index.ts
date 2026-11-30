import { defineAction, ActionError } from "astro:actions";
import { and, db, eq, ApiKey, Document, DocumentValues } from "astro:db";
import { z } from "astro:schema";
import { supabase, createRecoveryClient } from "@/lib/supabase";
import { createGettingStarted } from "@/utils/content";
import { generateApiKey, hashApiKey } from "@/utils/api-key";
import { patchValues } from "@/utils/values";

export const server = {
    auth: defineAction({
        accept: "form",
        input: z.object({
            type: z.enum(["login", "register"]).optional(),
            email: z.string().optional(),
            password: z.string().optional(),
            provider: z.string().optional()
        }),
        handler: async ({ type, email, password, provider }, context) => {
            if (provider === "google") {
                const { data, error } = await supabase.auth.signInWithOAuth({
                    provider,
                    options: {
                        redirectTo: `${context.url.origin}/api/auth/callback`
                    }
                });

                if (error) throw new ActionError({ code: "BAD_REQUEST" });
                return data.url;
            } else if (type && email && password) {
                const { data, error } = await supabase
                    .auth[type === "login" ? "signInWithPassword" : "signUp"]({ email, password });
                if (error || !data.session) throw new ActionError({ code: "BAD_REQUEST" });

                const { access_token, refresh_token, user } = data.session;
                context.cookies.set("sb-access-token", access_token, { path: "/" });
                context.cookies.set("sb-refresh-token", refresh_token, { path: "/" });

                // TODO: Only on register and oauth first signin
                if (type === "register") {
                    await createGettingStarted(user.id);
                }

                return "/docs";
            } else {
                context.cookies.delete("sb-access-token", { path: "/" });
                context.cookies.delete("sb-refresh-token", { path: "/" });
                return "/auth";
            }
        }
    }),
    resetPassword: defineAction({
        accept: "form",
        input: z.object({
            email: z.string().email()
        }),
        handler: async ({ email }, context) => {
            // Succeeds for unknown addresses as well, so that it does not reveal who has an account
            const { error } = await createRecoveryClient().auth.resetPasswordForEmail(email, {
                redirectTo: `${context.url.origin}/auth/reset`
            });
            if (error) throw new ActionError({ code: "BAD_REQUEST" });
        }
    }),
    updatePassword: defineAction({
        accept: "json",
        input: z.object({
            access_token: z.string(),
            refresh_token: z.string(),
            password: z.string().min(6)
        }),
        handler: async ({ password, ...tokens }, context) => {
            const client = createRecoveryClient();
            // A malformed token is thrown rather than returned as an error
            const { data } = await client.auth.setSession(tokens)
                .catch(() => ({ data: { session: null } }));
            if (!data.session) throw new ActionError({ code: "UNAUTHORIZED" });

            const { error: rejected } = await client.auth.updateUser({ password });
            if (rejected) throw new ActionError({ code: "BAD_REQUEST" });

            const { access_token, refresh_token } = data.session;
            context.cookies.set("sb-access-token", access_token, { path: "/" });
            context.cookies.set("sb-refresh-token", refresh_token, { path: "/" });
        }
    }),
    createDocument: defineAction({
        accept: "json",
        handler: async (_, { locals: { user }}) => {
            if (!user) throw new ActionError({ code: "UNAUTHORIZED" });

            const [document] = await db.insert(Document).values({
                id: crypto.randomUUID(),
                document: crypto.randomUUID(),
                updated: new Date(),
                user: user.id
            }).returning();

            return { id: document.id };
          },
    }),
    updateDocument: defineAction({
        accept: "json",
        input: z.object({
            id: z.string(),
            name: z.string().optional(),
            markdown: z.string().optional(),
            updated: z.date().optional()
        }),
        handler: async ({ id, name, markdown, updated = new Date() }, { locals: { user }}) => {
            if (!user) throw new ActionError({ code: "UNAUTHORIZED" });

            await db.update(Document)
                .set({ name, markdown, updated })
                .where(and(eq(Document.id, id), eq(Document.user, user.id)));
        }
    }),
    // Only the changed keys are sent, with null for removed ones, so that a tab that is still open
    // does not overwrite values changed elsewhere; the document is not marked as updated by them
    updateValues: defineAction({
        accept: "json",
        input: z.object({
            document: z.string(),
            values: z.record(z.string().nullable())
        }),
        handler: async ({ document, values }, { locals: { user }}) => {
            if (!user) throw new ActionError({ code: "UNAUTHORIZED" });

            const owned = await db.select().from(Document).where(
                and(eq(Document.document, document), eq(Document.user, user.id))
            ).get();
            if (!owned) throw new ActionError({ code: "BAD_REQUEST" });

            await patchValues(document, user.id, values);
        }
    }),
    publishDocument: defineAction({
        accept: "json",
        input: z.string(),
        handler: async (id, { locals: { user }}) => {
            if (!user) throw new ActionError({ code: "UNAUTHORIZED" });

            const [current] = await db.select().from(Document).where(
                and(eq(Document.id, id), eq(Document.user, user.id))
            );
            if (!current) throw new ActionError({ code: "BAD_REQUEST" });

            const versions = await db.select().from(Document).where(
                eq(Document.document, current.document)
            );
            await db.update(Document)
                .set({
                    version: Math.max(...versions.map(entry => entry.version ?? 0), 0) + 1,
                    updated: new Date()
                })
                .where(eq(Document.id, id));
        }
    }),
    duplicateDocument: defineAction({
        accept: "json",
        input: z.string(),
        handler: async (id, { locals: { user }}) => {
            if (!user) throw new ActionError({ code: "UNAUTHORIZED" });

            const [current] = await db.select().from(Document).where(
                and(eq(Document.id, id), eq(Document.user, user.id))
            );
            if (!current) throw new ActionError({ code: "BAD_REQUEST" });

            await db.insert(Document).values({
                ...current,
                id: crypto.randomUUID(),
                version: undefined,
                updated: new Date()
            });
        }
    }),
    deleteDocument: defineAction({
        accept: "json",
        input: z.string(),
        handler: async (id, { locals: { user }}) => {
            if (!user) throw new ActionError({ code: "UNAUTHORIZED" });

            const [deleted] = await db.delete(Document).where(
                and(eq(Document.id, id), eq(Document.user, user.id))
            ).returning();
            if (!deleted) throw new ActionError({ code: "BAD_REQUEST" });

            const remaining = await db.select().from(Document).where(
                eq(Document.document, deleted.document)
            );
            if (remaining.length) return `/docs/versions/${deleted.document}`;

            await db.delete(DocumentValues).where(eq(DocumentValues.document, deleted.document));
            return "/docs";
        }
    }),
    deleteDocuments: defineAction({
        accept: "json",
        input: z.string(),
        handler: async (document, { locals: { user }}) => {
            if (!user) throw new ActionError({ code: "UNAUTHORIZED" });

            await db.delete(Document).where(
                and(eq(Document.document, document), eq(Document.user, user.id))
            );
            await db.delete(DocumentValues).where(
                and(eq(DocumentValues.document, document), eq(DocumentValues.user, user.id))
            );
            return "/docs";
        }
    }),
    createApiKey: defineAction({
        accept: "json",
        handler: async (_, { locals: { user }}) => {
            if (!user) throw new ActionError({ code: "UNAUTHORIZED" });

            const key = generateApiKey();
            const values = { hash: await hashApiKey(key), created: new Date() };
            await db.insert(ApiKey)
                .values({ user: user.id, ...values })
                .onConflictDoUpdate({ target: ApiKey.user, set: values });

            return key;
        }
    }),
    deleteApiKey: defineAction({
        accept: "json",
        handler: async (_, { locals: { user }}) => {
            if (!user) throw new ActionError({ code: "UNAUTHORIZED" });

            await db.delete(ApiKey).where(eq(ApiKey.user, user.id));
        }
    })
}
