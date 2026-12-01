// The button side of the bot: which buttons each person sees, and what happens when one is tapped. Pure functions (no
// Deno, no network) so every path can be tested. Buttons only ever run the same read-only reports as the slash commands.
import type { BotName, Role } from '../_shared/telegramRoles.ts'
import { clip, type Deps, parseCommand, runCommand } from './commands.ts'

export type Button = { text: string; data: string }
export type Reply = {
  text: string
  /** Tappable buttons under the message. */
  buttons?: Button[][]
  /** A permanent keyboard at the bottom of the chat (private chats only). */
  keyboard?: string[][]
  /** Asks the person to reply to this message (used to type a business name). */
  forceReply?: string
}
export type Outcome = { replies: Reply[]; toast?: string }

type Action = { id: string; label: string; roles: Role[]; bots: BotName[] }
const BOTH: BotName[] = ['ops', 'support']
const OPS: BotName[] = ['ops']

// Order here is the order of the buttons.
export const ACTIONS: Action[] = [
  { id: 'health', label: '🟢 Health', roles: ['super', 'platform'], bots: OPS },
  { id: 'services', label: '🌐 Services up?', roles: ['super', 'platform', 'support', 'moderation'], bots: BOTH },
  { id: 'payments', label: '💳 Payments', roles: ['super', 'platform', 'finance'], bots: OPS },
  { id: 'payouts', label: '💸 Payouts', roles: ['super', 'finance'], bots: OPS },
  { id: 'support', label: '💬 Support queue', roles: ['super', 'platform', 'support'], bots: BOTH },
  { id: 'users', label: '👥 Users', roles: ['super', 'platform', 'moderation'], bots: OPS },
  { id: 'trials', label: '⏳ Trials', roles: ['super', 'platform', 'finance'], bots: OPS },
  { id: 'errors', label: '🐞 Errors', roles: ['super', 'platform'], bots: OPS },
  { id: 'capacity', label: '🗄️ Capacity', roles: ['super', 'platform'], bots: OPS },
  { id: 'security', label: '🔐 Security', roles: ['super', 'platform', 'moderation'], bots: OPS },
  { id: 'customers', label: '🧑‍🤝‍🧑 Customers', roles: ['super', 'platform', 'support', 'moderation'], bots: BOTH },
  { id: 'find', label: '🔎 Find a business', roles: ['super', 'platform', 'support', 'moderation'], bots: BOTH },
  { id: 'alerts', label: '🔔 Alerts', roles: ['super', 'platform'], bots: OPS },
  { id: 'ping', label: '🏓 Ping', roles: ['super', 'platform'], bots: OPS },
  { id: 'refresh', label: '🔄 Fresh scan', roles: ['super', 'platform'], bots: OPS },
]

export const MENU_LABEL = '📋 Menu'
export const PROMPT_FIND = '🔎 Which business? Reply to this message with its name (at least 2 letters).'
const COMMAND_ALIASES: Record<string, string> = { user: 'users', status: 'services', business: 'find' }
const TITLES: Record<BotName, string> = { ops: 'Zerøbyte Ops', support: 'Zerøbyte Support' }

export const canUse = (role: Role, bot: BotName, id: string) =>
  ACTIONS.some((a) => a.id === id && a.roles.includes(role) && a.bots.includes(bot))

export function menuButtons(role: Role, bot: BotName): Button[][] {
  const mine = ACTIONS.filter((a) => a.roles.includes(role) && a.bots.includes(bot))
  const rows: Button[][] = []
  for (let i = 0; i < mine.length; i += 2) rows.push(mine.slice(i, i + 2).map((a) => ({ text: a.label, data: `a:${a.id}` })))
  return rows
}

const menuReply = (role: Role, bot: BotName): Reply => ({
  text: `${TITLES[bot]}\nTap what you want to see.`,
  buttons: menuButtons(role, bot),
})

const withNav = (text: string, id: string): Reply => ({
  text,
  buttons: [[{ text: MENU_LABEL, data: 'a:menu' }, ...(id === 'find' ? [] : [{ text: '🔄 Again', data: `a:${id}` }])]],
})

type TgChat = { id?: number; type?: string }
export type TgUpdate = {
  message?: { text?: string; chat?: TgChat; reply_to_message?: { text?: string } }
  callback_query?: { id?: string; data?: string; message?: { chat?: TgChat } }
}

export function updateChatId(update: TgUpdate): number | undefined {
  return update.callback_query?.message?.chat?.id ?? update.message?.chat?.id
}

async function runAction(id: string, arg: string, deps: Deps): Promise<string | null> {
  const reply = await runCommand(`/${id === 'find' ? 'business' : id}${arg ? ` ${arg}` : ''}`, deps)
  return reply
}

/** Turns one Telegram update into the messages to send back. Returns null when the bot should stay silent. */
export async function handleUpdate(update: TgUpdate, ctx: { deps: Deps; role: Role; bot: BotName }): Promise<Outcome | null> {
  const { deps, role, bot } = ctx

  // A tapped button.
  const tap = update.callback_query
  if (tap) {
    const data = typeof tap.data === 'string' ? tap.data : ''
    const match = data.match(/^a:([a-z]+)$/)
    if (!match) return { replies: [], toast: 'That button is out of date. Send /menu.' }
    const id = match[1]
    if (id === 'menu') return { replies: [menuReply(role, bot)] }
    if (!canUse(role, bot, id)) return { replies: [], toast: 'That is not available for your role.' }
    if (id === 'find') return { replies: [{ text: PROMPT_FIND, forceReply: 'Business name' }] }
    const text = await runAction(id, '', deps)
    return text ? { replies: [withNav(text, id)] } : { replies: [] }
  }

  const message = update.message
  const text = message?.text
  if (typeof text !== 'string') return null
  const isPrivate = message?.chat?.type === 'private'

  // The answer to "Which business?".
  if (message?.reply_to_message?.text === PROMPT_FIND && !text.trim().startsWith('/')) {
    if (!canUse(role, bot, 'find')) return { replies: [{ text: 'That is not available for your role.' }] }
    const result = await runAction('find', text.trim().slice(0, 80), deps)
    return { replies: [withNav(result ?? 'No business found.', 'find')] }
  }

  // The permanent "Menu" button at the bottom of the chat.
  if (text.trim() === MENU_LABEL) return { replies: [menuReply(role, bot)] }

  const command = parseCommand(text)
  if (!command) {
    // Ordinary chat. In a private chat offer the buttons; in a group stay quiet so people can talk.
    return isPrivate ? { replies: [menuReply(role, bot)] } : null
  }
  if (command.name === 'start')
    return {
      replies: [
        menuReply(role, bot),
        { text: `Tip: the “${MENU_LABEL}” button below brings this menu back any time.`, keyboard: [[MENU_LABEL]] },
      ],
    }
  if (command.name === 'menu') return { replies: [menuReply(role, bot)] }

  const id = COMMAND_ALIASES[command.name] ?? command.name
  const known = ACTIONS.some((a) => a.id === id)
  if (known && !canUse(role, bot, id)) return { replies: [{ text: 'That is not available for your role. Send /menu to see what you can use.' }] }
  if (id === 'find' && command.arg.length < 2) return { replies: [{ text: PROMPT_FIND, forceReply: 'Business name' }] }
  const result = await runCommand(text, deps)
  if (result === null) return null
  return { replies: [known ? withNav(clip(result), id) : { text: result }] }
}
