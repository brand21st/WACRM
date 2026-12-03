/**
 * Customer-facing copy and reply ids for the versioned address
 * confirmation. Pure — no I/O.
 *
 * Reply id: `wac_oa:<ok|edit>:<token>`. The token is random and maps
 * to exactly one `commerce_order_addresses` row (one address VERSION),
 * so an old message can never approve a newer address.
 */

import { randomBytes } from 'node:crypto'

import { addressLines, normalizeIndianMobile, type OrderAddress } from './address'

const PREFIX = 'wac_oa'
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,64}$/

export function newConfirmToken(): string {
  return randomBytes(18).toString('base64url') // 24 chars
}

export function confirmReplyId(token: string): string {
  return `${PREFIX}:ok:${token}`
}

export function editReplyId(token: string): string {
  return `${PREFIX}:edit:${token}`
}

export interface OrderAddressReply {
  action: 'confirm' | 'edit'
  token: string
}

/** Parse a tapped button / template quick-reply payload. */
export function parseOrderAddressReply(raw: string | null | undefined): OrderAddressReply | null {
  const parts = (raw ?? '').trim().split(':')
  if (parts.length !== 3 || parts[0] !== PREFIX) return null
  const [, action, token] = parts
  if (!TOKEN_PATTERN.test(token)) return null
  if (action === 'ok') return { action: 'confirm', token }
  if (action === 'edit') return { action: 'edit', token }
  return null
}

export const CUSTOMER_LANGUAGES = ['en', 'ml', 'ta', 'hi'] as const
export type CustomerLanguage = (typeof CUSTOMER_LANGUAGES)[number]

export function customerLanguage(raw: string | null | undefined): CustomerLanguage {
  const code = (raw ?? '').toLowerCase().slice(0, 2)
  return (CUSTOMER_LANGUAGES as readonly string[]).includes(code) ? (code as CustomerLanguage) : 'en'
}

interface Copy {
  title: string
  orderId: string
  name: string
  address: string
  pin: string
  mobile: string
  confirmButton: string
  editButton: string
  prompt: string
  confirmed: string
  editAsk: string
  stale: string
  alreadyConfirmed: string
  locked: string
  reminder: string
  /** Merchant's "Request Address" — {ref} is the order id. */
  askAddress: string
}

const COPY: Record<CustomerLanguage, Copy> = {
  en: {
    title: '📦 Confirm Your Delivery Address',
    orderId: 'Order ID',
    name: 'Name',
    address: 'Address',
    pin: 'PIN Code',
    mobile: 'Mobile',
    confirmButton: '✅ Confirm Address',
    editButton: '✏️ Edit Address',
    prompt: 'Please check the details and confirm.',
    confirmed: '✅ Thank you! Your delivery address is confirmed.',
    editAsk: 'Sure — what would you like to change in the address?',
    stale: 'This address was updated. Please use the latest confirmation message.',
    alreadyConfirmed: 'Your address is already confirmed. ✅',
    locked: 'Your order is already being shipped, so the address can no longer be changed here. Our team will help you.',
    reminder: 'Reminder: please confirm your delivery address so we can ship your order.',
    askAddress: 'To ship order {ref}, please send the delivery address: name, mobile, house / building, street / area, city, state and PIN code.',
  },
  ml: {
    title: '📦 ഡെലിവറി വിലാസം സ്ഥിരീകരിക്കുക',
    orderId: 'ഓർഡർ ഐഡി',
    name: 'പേര്',
    address: 'വിലാസം',
    pin: 'പിൻ കോഡ്',
    mobile: 'മൊബൈൽ',
    confirmButton: '✅ സ്ഥിരീകരിക്കുക',
    editButton: '✏️ തിരുത്തുക',
    prompt: 'വിവരങ്ങൾ പരിശോധിച്ച് സ്ഥിരീകരിക്കുക.',
    confirmed: '✅ നന്ദി! നിങ്ങളുടെ ഡെലിവറി വിലാസം സ്ഥിരീകരിച്ചു.',
    editAsk: 'ശരി — വിലാസത്തിൽ എന്താണ് മാറ്റേണ്ടത്?',
    stale: 'ഈ വിലാസം പുതുക്കിയിട്ടുണ്ട്. ഏറ്റവും പുതിയ സ്ഥിരീകരണ സന്ദേശം ഉപയോഗിക്കുക.',
    alreadyConfirmed: 'നിങ്ങളുടെ വിലാസം ഇതിനകം സ്ഥിരീകരിച്ചിട്ടുണ്ട്. ✅',
    locked: 'നിങ്ങളുടെ ഓർഡർ ഷിപ്പിംഗിലാണ്, അതിനാൽ ഇവിടെ വിലാസം മാറ്റാൻ കഴിയില്ല. ഞങ്ങളുടെ ടീം സഹായിക്കും.',
    reminder: 'ഓർമ്മപ്പെടുത്തൽ: ഓർഡർ അയയ്ക്കാൻ ദയവായി ഡെലിവറി വിലാസം സ്ഥിരീകരിക്കുക.',
    askAddress: 'ഓർഡർ {ref} അയയ്ക്കാൻ ഡെലിവറി വിലാസം അയയ്ക്കുക: പേര്, മൊബൈൽ, വീട് / കെട്ടിടം, തെരുവ് / സ്ഥലം, നഗരം, സംസ്ഥാനം, പിൻ കോഡ്.',
  },
  ta: {
    title: '📦 டெலிவரி முகவரியை உறுதிப்படுத்தவும்',
    orderId: 'ஆர்டர் ஐடி',
    name: 'பெயர்',
    address: 'முகவரி',
    pin: 'பின் கோடு',
    mobile: 'மொபைல்',
    confirmButton: '✅ உறுதிப்படுத்து',
    editButton: '✏️ திருத்து',
    prompt: 'விவரங்களைச் சரிபார்த்து உறுதிப்படுத்தவும்.',
    confirmed: '✅ நன்றி! உங்கள் டெலிவரி முகவரி உறுதிப்படுத்தப்பட்டது.',
    editAsk: 'சரி — முகவரியில் எதை மாற்ற வேண்டும்?',
    stale: 'இந்த முகவரி புதுப்பிக்கப்பட்டது. சமீபத்திய உறுதிப்படுத்தல் செய்தியைப் பயன்படுத்தவும்.',
    alreadyConfirmed: 'உங்கள் முகவரி ஏற்கனவே உறுதிப்படுத்தப்பட்டது. ✅',
    locked: 'உங்கள் ஆர்டர் ஏற்கனவே அனுப்பப்படுகிறது, எனவே இங்கு முகவரியை மாற்ற முடியாது. எங்கள் குழு உதவும்.',
    reminder: 'நினைவூட்டல்: உங்கள் ஆர்டரை அனுப்ப டெலிவரி முகவரியை உறுதிப்படுத்தவும்.',
    askAddress: 'ஆர்டர் {ref} அனுப்ப டெலிவரி முகவரியை அனுப்பவும்: பெயர், மொபைல், வீடு / கட்டிடம், தெரு / பகுதி, நகரம், மாநிலம், பின் கோடு.',
  },
  hi: {
    title: '📦 अपना डिलीवरी पता कन्फर्म करें',
    orderId: 'ऑर्डर आईडी',
    name: 'नाम',
    address: 'पता',
    pin: 'पिन कोड',
    mobile: 'मोबाइल',
    confirmButton: '✅ पता कन्फर्म करें',
    editButton: '✏️ पता बदलें',
    prompt: 'कृपया विवरण जाँचें और कन्फर्म करें।',
    confirmed: '✅ धन्यवाद! आपका डिलीवरी पता कन्फर्म हो गया है।',
    editAsk: 'ज़रूर — पते में क्या बदलना है?',
    stale: 'यह पता अपडेट हो चुका है। कृपया नवीनतम कन्फर्मेशन संदेश का उपयोग करें।',
    alreadyConfirmed: 'आपका पता पहले ही कन्फर्म हो चुका है। ✅',
    locked: 'आपका ऑर्डर शिप हो रहा है, इसलिए यहाँ पता नहीं बदला जा सकता। हमारी टीम आपकी मदद करेगी।',
    reminder: 'रिमाइंडर: ऑर्डर भेजने के लिए कृपया अपना डिलीवरी पता कन्फर्म करें।',
    askAddress: 'ऑर्डर {ref} भेजने के लिए कृपया डिलीवरी पता भेजें: नाम, मोबाइल, मकान / बिल्डिंग, गली / इलाका, शहर, राज्य और पिन कोड।',
  },
}

export function confirmationCopy(lang: CustomerLanguage): Copy {
  return COPY[lang]
}

/** The interactive message (≤ 1024 body chars, 2 reply buttons). */
export function addressConfirmationMessage(args: {
  orderRef: string
  address: OrderAddress
  token: string
  lang: CustomerLanguage
}) {
  const c = COPY[args.lang]
  const a = args.address
  const body = [
    c.title,
    '',
    `${c.orderId}: ${args.orderRef}`,
    `${c.name}: ${a.receiver_name ?? ''}`,
    `${c.address}: ${addressLines(a)}`,
    `${c.pin}: ${a.pincode ?? ''}`,
    `${c.mobile}: ${normalizeIndianMobile(a.mobile) ?? a.mobile ?? ''}`,
    '',
    c.prompt,
  ].join('\n')
  return {
    kind: 'buttons' as const,
    body: body.slice(0, 1024),
    buttons: [
      { id: confirmReplyId(args.token), title: c.confirmButton },
      { id: editReplyId(args.token), title: c.editButton },
    ],
  }
}

/**
 * Body params for the approved template used outside the 24-hour
 * window. Template contract (documented in the plan):
 *   {{1}} name, {{2}} order id, {{3}} address, {{4}} PIN, {{5}} mobile
 *   button 0 = quick reply "Confirm", button 1 = quick reply "Edit"
 */
export function confirmationTemplateParams(args: {
  orderRef: string
  address: OrderAddress
  token: string
}) {
  const a = args.address
  return {
    body: [
      a.receiver_name ?? '',
      args.orderRef,
      addressLines(a),
      a.pincode ?? '',
      normalizeIndianMobile(a.mobile) ?? a.mobile ?? '',
    ],
    buttonParams: { 0: confirmReplyId(args.token), 1: editReplyId(args.token) },
  }
}

const STOP_WORDS = /^\s*(stop|unsubscribe|stop reminders?|no more messages|बंद करो|നിർത്തുക|நிறுத்து)\s*[.!]?\s*$/i

/** Customer asked us to stop messaging (cancels pending reminders). */
export function isReminderOptOut(text: string | null | undefined): boolean {
  return STOP_WORDS.test(text ?? '')
}
