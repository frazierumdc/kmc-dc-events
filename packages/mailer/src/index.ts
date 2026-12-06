// Gmail sender, email templates, the mail memory and the emails themselves; and the CLI (cli.ts).
export * from "./config.ts";
export * from "./fake.ts";
export * from "./gmail.ts";
export * from "./groups.ts";
export * from "./mime.ts";
export * from "./templates/index.ts";
// The mail run, for the send-email job (ADR 0020).
export * from "./cli-settings.ts";
export * from "./mail-context.ts";
export * from "./mail-memory.ts";
export * from "./mail-state.ts";
export * from "./send.ts";
export * from "./by-name.ts";
