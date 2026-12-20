type Role = "system" | "user" | "assistant" | "tool"

export interface Part {
  readonly type: string
  readonly [key: string]: unknown
}

export interface Msg {
  readonly id?: string
  readonly role: Role
  readonly content: readonly Part[]
  readonly [key: string]: unknown
}

/**
 * An archivable step in the conversation: a user message, a system message, or an
 * assistant message together with the tool results that answer its tool calls.
 * Grouping this way means archiving can never split a tool call from its result.
 */
export interface Unit {
  /** Absent when the host supplies no durable identity; those units cannot be archived. */
  readonly key?: string
  readonly role: "system" | "user" | "assistant"
  readonly messages: readonly Msg[]
  readonly tokens: number
  /** Estimated image and other media tokens included in tokens. */
  readonly mediaTokens: number
  readonly label: string
  readonly text: string
}

export interface Block {
  readonly id: string
  readonly start: string
  readonly end: string
  /** Ordered identities of the units captured by this archive; refs are display labels only. */
  readonly unitKeys: readonly string[]
  readonly summary: string
  readonly topic?: string
  /** Estimated tokens of the original messages the block replaces. */
  readonly tokens: number
  readonly createdAt: number
  /** Blocks that were archived into this one and come back when it is restored. */
  readonly children: readonly string[]
  parent?: string
}

/** A catalog identity, or an anonymous unit anchored to the next identified unit. */
export type CatalogMarker =
  | { readonly ref: string; readonly digest: string }
  | { readonly before: string; readonly offset: number; readonly digest: string }

export interface SessionState {
  version: 1
  nextRef: number
  nextBlock: number
  /** Unit key to ref ID, e.g. `msg_abc` → `m12`. */
  refs: Record<string, string>
  blocks: Record<string, Block>
  /** Catalogs hidden at archive commits, conditional on their recorded replacement surviving. */
  catalogPruning?: { readonly target: CatalogMarker; readonly replacement: CatalogMarker }[]
  /** Refs whose original messages are stored, so they outlive compaction. */
  snapshots?: Record<string, true>
  /** Ref allocation watermark at compaction; used only to distinguish checkpoint/revert boundaries. */
  compactedThrough?: number
  /** Transcript order at the latest compaction, so detached originals are never sorted by ref number. */
  compactedKeys?: string[]
}

export const emptyState = (): SessionState => ({
  version: 1,
  nextRef: 1,
  nextBlock: 1,
  refs: {},
  blocks: {},
})
