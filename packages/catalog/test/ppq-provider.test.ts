import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { resolveProviderModels } from "@oh-my-pi/pi-catalog/model-manager";
import { ppqModelManagerOptions } from "@oh-my-pi/pi-catalog/provider-models/openai-compat";
import type { FetchImpl } from "@oh-my-pi/pi-catalog/types";

// Row shapes copied from the live `GET https://api.ppq.ai/v1/models` roster.
const ROSTER = {
	object: "list",
	data: [
		{
			id: "example/chat-tools",
			object: "model",
			type: "chat",
			name: "Example Chat",
			context_length: 262144,
			architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
			supported_parameters: ["max_tokens", "reasoning_effort", "tools"],
			pricing: {
				type: "per_token",
				currency: "USD",
				input_per_1M_tokens: 2.11,
				output_per_1M_tokens: 10.55,
				cache_read_per_1M_tokens: 0.1055,
				cache_write_per_1M_tokens: 2.6375,
			},
		},
		{
			id: "example/image-gen",
			object: "model",
			type: "chat",
			name: "Example Image",
			context_length: 32768,
			architecture: { input_modalities: ["text"], output_modalities: ["image"] },
			supported_parameters: ["max_tokens"],
			pricing: { type: "per_token", currency: "USD", input_per_1M_tokens: 1, output_per_1M_tokens: 1 },
		},
		{ id: "auto", object: "model", type: "chat", name: "Auto Model", context_length: 2000000 },
	],
};

function rosterFetch(calls: Array<{ url: string; authorization: string | null }>): FetchImpl {
	return (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		// Only the PPQ roster is under test; the shared catalog mirror stays offline.
		if (!url.startsWith("https://api.ppq.ai/")) return new Response("", { status: 404 });
		calls.push({ url, authorization: new Headers(init?.headers).get("authorization") });
		return new Response(JSON.stringify(ROSTER), { status: 200, headers: { "Content-Type": "application/json" } });
	}) as FetchImpl;
}

let tempDir: string | undefined;

afterEach(async () => {
	if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
	tempDir = undefined;
});

describe("PPQ provider discovery", () => {
	test("reads the public roster without a key, maps per-million prices, and drops tool-less rows", async () => {
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "omp-ppq-"));
		const calls: Array<{ url: string; authorization: string | null }> = [];
		const { models } = await resolveProviderModels(
			{ ...ppqModelManagerOptions({ fetch: rosterFetch(calls) }), cacheDbPath: path.join(tempDir, "models.db") },
			"online",
		);

		expect(calls).toEqual([{ url: "https://api.ppq.ai/v1/models", authorization: null }]);
		expect(models.map(model => model.id).sort()).toEqual(["auto", "example/chat-tools"]);

		const chat = models.find(model => model.id === "example/chat-tools");
		expect(chat?.cost).toEqual({ input: 2.11, output: 10.55, cacheRead: 0.1055, cacheWrite: 2.6375 });
		expect(chat?.reasoning).toBe(true);
		expect(chat?.input).toEqual(["text", "image"]);
		expect(chat?.contextWindow).toBe(262144);
		// The row lists `tools` but not `tool_choice`.
		expect(chat?.compat?.supportsToolChoice).toBe(false);
	});
});
