import type { Msg, Part, Unit } from "./types.ts"
import { mediaTokens } from "./media.ts"

const estimateTokens = (chars: number) => Math.ceil(chars / 4)

const stringify = (value: unknown): string => {
  if (typeof value === "string") return value
  try {
    return JSON.stringify(value) ?? ""
  } catch {
    return String(value)
  }
}

const toolResultText = (result: unknown): string => {
  if (!result || typeof result !== "object") return stringify(result)
  const { type, value } = result as { type?: string; value?: unknown }
  if (type === "content" && Array.isArray(value)) {
    return value.map((item) => {
      if (item?.type === "text") return String(item.text)
      const uri = typeof item?.uri === "string" && item.uri.includes("://") ? item.uri : ""
      return `[file ${item?.name ?? uri}]`
    }).join("\n")
  }
  return stringify(value)
}

const partText = (part: Part): string => {
  switch (part.type) {
    case "text":
    case "reasoning":
      return String(part.text ?? "")
    case "tool-call":
      return `${String(part.name)}(${stringify(part.input)})`
    case "tool-result":
      return toolResultText(part.result)
    case "media":
      return "[media]"
    default:
      return ""
  }
}

const partMediaTokens = (part: Part, model?: string) => {
  if (part.type === "media") return mediaTokens(part, model)
  const result = part.result as { type?: string; value?: unknown } | undefined
  return part.type === "tool-result" && result?.type === "content" && Array.isArray(result.value)
    ? result.value.reduce((sum, item) => sum + mediaTokens(item, model), 0) : 0
}

/** Provider-independent text representation, shared by size checks and unit previews. */
export const messagesText = (messages: readonly Msg[]): string => messages
  .flatMap((message) => message.content)
  .map(partText)
  .filter(Boolean)
  .join("\n")

const messageTextTokens = (message: Msg) => message.content.reduce((sum, part) =>
  sum + (part.type === "media" ? 0 : estimateTokens(partText(part).length)), 4)

const unitKey = (message: Msg) => {
  if (message.id) return message.id
  const result = message.content.find((part) => part.type === "tool-result")
  if (result && typeof result.id === "string") return `tool:${result.id}`
  return undefined
}

const labelFor = (role: Unit["role"], messages: readonly Msg[]) => {
  if (role !== "assistant") return role
  const tools = [
    ...new Set(
      messages
        .flatMap((message) => message.content)
        .filter((part) => part.type === "tool-call")
        .map((part) => String(part.name)),
    ),
  ]
  return tools.length ? `tools:${tools.join(",")}` : "assistant"
}

const makeUnit = (key: string | undefined, role: Unit["role"], messages: Msg[], model?: string): Unit => {
  const media = messages.reduce((sum, message) => sum + message.content.reduce((n, part) => n + partMediaTokens(part, model), 0), 0)
  return {
    key,
    role,
    messages,
    tokens: media + messages.reduce((sum, message) => sum + messageTextTokens(message), 0),
    mediaTokens: media,
    label: labelFor(role, messages),
    text: messagesText(messages),
  }
}

export const groupUnits = (messages: readonly Msg[], model?: string): Unit[] => {
  const groups: { key?: string; role: Unit["role"]; messages: Msg[] }[] = []
  messages.forEach((message) => {
    const last = groups.at(-1)
    if (message.role === "tool" && last?.role === "assistant") {
      last.messages.push(message)
      return
    }
    const role = message.role === "tool" ? "user" : message.role
    groups.push({ key: unitKey(message), role, messages: [message] })
  })
  return groups.map((group) => makeUnit(group.key, group.role, group.messages, model))
}
