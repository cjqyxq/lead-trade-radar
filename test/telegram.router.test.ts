import { describe, expect, it } from "vitest";
import { TelegramError, TelegramRouter } from "../src/adapters/telegram/client.ts";

class FakeResponse {
  readonly ok = true;
  readonly status = 200;
  readonly headers = new Headers();
  private id = 0;
  constructor(public url: string) {}
  async json() {
    return { ok: true, result: { message_id: ++this.id } };
  }
}

describe("TelegramRouter（按交易员路由到不同机器人/聊天）", () => {
  function makeRouter(
    routes: Map<string, { token: string; chatId: string }>,
    fallbackToken: string | null,
    fallbackChatId: string | null,
  ) {
    const calls: Array<{ url: string; body: string | undefined }> = [];
    const fetchFn: typeof globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), body: typeof init?.body === "string" ? init.body : undefined });
      return new FakeResponse(String(input)) as unknown as Response;
    };
    const router = new TelegramRouter({ fetch: fetchFn, routes, fallbackToken, fallbackChatId });
    return { router, calls };
  }

  it("按交易员使用各自的机器人和聊天", async () => {
    const routes = new Map([
      ["ethsun", { token: "TOKEN_ETH", chatId: "111" }],
      ["jingmu", { token: "TOKEN_JM", chatId: "222" }],
    ]);
    const { router, calls } = makeRouter(routes, "TOKEN_DEFAULT", "999");

    await router.sendMessage("ethsun", "信号 A");
    await router.sendMessage("jingmu", "信号 B");

    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain("/botTOKEN_ETH/sendMessage");
    expect((calls[0]!.body ?? "")).toContain('"chat_id":"111"');
    expect(calls[1]!.url).toContain("/botTOKEN_JM/sendMessage");
    expect((calls[1]!.body ?? "")).toContain('"chat_id":"222"');
  });

  it("没单独配置的交易员回落到全局机器人和聊天", async () => {
    const routes = new Map([["ethsun", { token: "TOKEN_ETH", chatId: "111" }]]);
    const { router, calls } = makeRouter(routes, "TOKEN_DEFAULT", "999");

    await router.sendMessage("aoying", "信号 C");
    expect(calls[0]!.url).toContain("/botTOKEN_DEFAULT/sendMessage");
    expect((calls[0]!.body ?? "")).toContain('"chat_id":"999"');
  });

  it("既没有路由也没有全局回落时抛永久错误，供 outbox 丢弃", async () => {
    const { router } = makeRouter(new Map(), null, null);
    await expect(router.sendMessage("aoying", "信号")).rejects.toBeInstanceOf(TelegramError);
    try {
      await router.sendMessage("aoying", "信号");
    } catch (e) {
      expect((e as TelegramError).permanent).toBe(true);
    }
  });
});
