import type { Plugin } from "@opencode/plugin"
import { Media, Message } from "@opencode/ai/effect"
import { Schema } from "effect"
import { stripEchoedTags, type MakeMessage } from "../../core/projection.ts"
import type { Msg } from "../../core/types.ts"

export type ModelContext = Extract<Parameters<Parameters<Plugin.Context["session"]["hook"]>[1]>[0], { tools: unknown; messages: unknown }>

export const modelKey = (model: ModelContext["model"]) => `${model.providerID}/${model.id}#${model.variant === "default" ? "" : model.variant ?? ""}`

// OpenCode adds hook-only metadata outside the Message schema; constructors discard it.
const withMetadata = <T extends object>(copy: T, metadata: unknown): T =>
  metadata === undefined ? copy : Object.assign(copy, { metadata })

export const makerFor = (incoming: readonly Msg[]): MakeMessage => {
  const constructors = new Map(incoming.map((message) => [message.role, message.constructor as new (input: Msg) => Msg]))
  return (message) => {
    try {
      const Ctor = constructors.get(message.role)
      const copy = Ctor ? new Ctor(message) : Message.make(message as Parameters<typeof Message.make>[0]) as unknown as Msg
      return withMetadata(copy, message.metadata)
    } catch {
      return message
    }
  }
}

/** Snapshots are JSON, so decode their media with the host message schema, not its constructor. */
export const snapshotMakerFor = (incoming: readonly Msg[]): MakeMessage => {
  const constructors = new Map(incoming.map((message) => [message.role, message.constructor]))
  const decoders = new Map<Msg["role"], (value: unknown) => Msg>()
  const make = makerFor(incoming)
  return (message) => {
    try {
      let decode = decoders.get(message.role)
      if (!decode) {
        const ctor = constructors.get(message.role)
        const schema = ctor && ctor !== Object ? ctor : Message
        decode = Schema.decodeUnknownSync(Schema.toCodecJson(schema as unknown as Schema.Codec<Msg>))
        decoders.set(message.role, decode)
      }
      return withMetadata(decode(message), message.metadata)
    } catch (error) {
      // A plain media object is not usable by the host; never silently restore one.
      if (message.content.some((part) => part.type === "media")) throw error
      return make(message)
    }
  }
}

export const stripAll = (incoming: readonly Msg[], make: MakeMessage) =>
  incoming.map((message) => {
    const stripped = stripEchoedTags(message)
    return stripped ? make(stripped) : message
  })

export const forkRequest = (request: ModelContext): ModelContext => {
  // Assets have private caches and methods: structuredClone alone would destroy them.
  const messages = request.messages.map((message) => {
    // Host and plugin can load distinct copies of @opencode/ai. Each validates
    // Media.Asset by identity, so preserve the constructors from the host.
    const copy = {
      ...structuredClone({ ...message, content: [] }),
      content: message.content.map((part) => {
        if (part.type !== "media") return structuredClone(part)
        // URL assets carry private download credentials and middleware. Reusing
        // the host asset preserves them; its public source and metadata are readonly.
        if (part.media.source.type === "url") {
          return { ...structuredClone({ ...part, media: undefined }), media: part.media }
        }
        const AssetCtor = part.media.constructor as typeof Media.Asset
        // Host versions expose either providerMetadata or native.
        const asset = part.media as typeof part.media & {
          native?: Record<string, Record<string, unknown>>
          providerMetadata?: Record<string, Record<string, unknown>>
        }
        const input = {
          source: structuredClone(asset.source),
          info: structuredClone(asset.info),
          native: structuredClone(asset.native),
          providerMetadata: structuredClone(asset.providerMetadata),
        }
        return {
          ...structuredClone({ ...part, media: undefined }),
          media: new AssetCtor(input as Media.Asset.Input),
        }
      }),
    } as typeof message
    const metadata = (copy as typeof copy & { readonly metadata?: unknown }).metadata
    if (message.constructor === Object) return withMetadata(Message.make(copy as Parameters<typeof Message.make>[0]), metadata)
    const MessageCtor = message.constructor as new (input: typeof message) => typeof message
    return withMetadata(new MessageCtor(copy), metadata)
  })
  return {
    ...request,
    model: { ...request.model },
    system: structuredClone(request.system),
    messages,
    tools: structuredClone(request.tools),
    options: structuredClone(request.options),
  }
}
