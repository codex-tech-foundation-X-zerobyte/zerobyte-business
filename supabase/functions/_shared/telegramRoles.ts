// Who may talk to a Telegram bot, and which kind of notice each person receives. Pure functions (no Deno, no network)
// so the rules can be tested.
//
// A bot's chat list is a secret, for example:  TELEGRAM_CHAT_ID = "111222333, 444555666:finance, 777888999:support"
// Each entry is a Telegram chat id, optionally followed by ":role". A chat with no role gets the bot's default role
// ("super" on the main bot, "support" on the support bot). A role that is not recognised gets NO access, so a typo can
// never hand someone more power than intended.

export type Role = 'super' | 'platform' | 'finance' | 'support' | 'moderation'
export type Topic = 'payment' | 'error' | 'downtime' | 'support' | 'report'
export type BotName = 'ops' | 'support'
export type Recipient = { chatId: string; role: Role }

export const BOT_ENV: Record<BotName, { token: string; chats: string; secret: string; defaultRole: Role; title: string }> = {
  ops: { token: 'TELEGRAM_BOT_TOKEN', chats: 'TELEGRAM_CHAT_ID', secret: 'TELEGRAM_WEBHOOK_SECRET', defaultRole: 'super', title: 'Zerøbyte Ops' },
  support: {
    token: 'TELEGRAM_SUPPORT_BOT_TOKEN',
    chats: 'TELEGRAM_SUPPORT_CHAT_ID',
    secret: 'TELEGRAM_SUPPORT_WEBHOOK_SECRET',
    defaultRole: 'support',
    title: 'Zerøbyte Support',
  },
}

const ROLE_NAMES: Record<string, Role> = {
  super: 'super',
  superadmin: 'super',
  owner: 'super',
  platform: 'platform',
  ops: 'platform',
  finance: 'finance',
  support: 'support',
  moderation: 'moderation',
  mod: 'moderation',
}

/** Which roles receive which automatic notices. */
export const TOPIC_ROLES: Record<Topic, Role[]> = {
  payment: ['super', 'platform', 'finance'],
  error: ['super', 'platform'],
  downtime: ['super', 'platform', 'support'],
  support: ['super', 'support'],
  report: ['super', 'platform'],
}

export function parseRecipients(value: string | undefined, defaultRole: Role): Recipient[] {
  if (!value) return []
  const out: Recipient[] = []
  for (const raw of value.split(',')) {
    const entry = raw.trim()
    if (!entry) continue
    const [id, label] = entry.split(':').map((part) => part.trim())
    if (!id || !/^-?\d+$/.test(id)) continue
    if (label === undefined || label === '') {
      out.push({ chatId: id, role: defaultRole })
      continue
    }
    const role = ROLE_NAMES[label.toLowerCase()]
    if (role) out.push({ chatId: id, role })
  }
  return out
}

export function roleOfChat(chatId: unknown, value: string | undefined, defaultRole: Role): Role | null {
  if (chatId === undefined || chatId === null) return null
  return parseRecipients(value, defaultRole).find((recipient) => recipient.chatId === String(chatId))?.role ?? null
}

export function recipientsFor(value: string | undefined, defaultRole: Role, topic: Topic): Recipient[] {
  const roles = TOPIC_ROLES[topic]
  return parseRecipients(value, defaultRole).filter((recipient) => roles.includes(recipient.role))
}
