// 仅预览：设置 REPUSH_DRY 后复用 repush.mts（dry 模式不需要代理、不发消息）
process.env.REPUSH_DRY = "1";
await import("./repush.mts");
