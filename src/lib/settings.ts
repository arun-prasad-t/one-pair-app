import {createStore} from './store'

export type ThemeName = 'material' | 'glass' | 'neumorph' | 'amoled' | 'paper' | 'aurora'
export type Scheme = 'system' | 'light' | 'dark'
export type WallpaperKind = 'none' | 'gradient' | 'daily' | 'custom' | 'shared'
export type LockMode = 'off' | 'pin' | 'bio'
export type NudgeLevel = 'off' | 'gentle' | 'balanced'

export type IceServer = {urls: string; username?: string; credential?: string}

export type Settings = {
  theme: ThemeName
  scheme: Scheme
  accent: string
  wallpaper: WallpaperKind
  wallpaperValue: string // gradient id or media id
  wallpaperDim: number // 0..0.8
  wallpaperBlur: number // px
  // security
  lockMode: LockMode
  pinHash: string
  pinSalt: string
  pinLength: number
  autoLockSec: number
  privacyBlur: boolean
  bioCredentialId: string // WebAuthn credential (web builds)
  // nudges & alerts
  nudgeLevel: NudgeLevel
  activityAlerts: boolean // notify for daily questions, photos, letters, memories, moods, reactions & games
  quietStart: number // hour 0-23
  quietEnd: number
  // connectivity
  useCommunityTurn: boolean
  customIce: IceServer[]
  ntfyEnabled: boolean
  keepAlive: boolean // Android: foreground service so messages & calls arrive while in background
  ntfyServer: string
  // caffeine tracker
  caffeineGoal: number
  caffeineMgPerCup: number
  // misc
  haptics: boolean
  sounds: boolean
  enterToSend: boolean
  reduceMotion: boolean
  activePairId: string
  startTab: 'home' | 'chat' | 'moments' | 'play' // page the app opens on
}

export const ACCENTS = ['#6b3fa0', '#8b46b5', '#b8427c', '#4f46a8', '#c45b33', '#b07b28', '#0f5c56', '#332b3d']

export const settings = createStore<Settings>(
  {
    theme: 'material',
    scheme: 'system',
    accent: ACCENTS[0],
    wallpaper: 'none',
    wallpaperValue: 'dusk',
    wallpaperDim: 0.2,
    wallpaperBlur: 0,
    lockMode: 'off',
    pinHash: '',
    pinSalt: '',
    pinLength: 4,
    autoLockSec: 30,
    privacyBlur: true,
    bioCredentialId: '',
    nudgeLevel: 'gentle',
    activityAlerts: true,
    quietStart: 22,
    quietEnd: 8,
    useCommunityTurn: true,
    customIce: [],
    ntfyEnabled: false,
    keepAlive: true,
    ntfyServer: 'https://ntfy.sh',
    caffeineGoal: 4,
    caffeineMgPerCup: 95,
    haptics: true,
    sounds: true,
    enterToSend: false,
    reduceMotion: false,
    activePairId: '',
    startTab: 'home'
  },
  'onepair.settings'
)

export const STUN_SERVERS: IceServer[] = [
  {urls: 'stun:stun.l.google.com:19302'},
  {urls: 'stun:stun1.l.google.com:19302'},
  {urls: 'stun:stun.cloudflare.com:3478'},
  {urls: 'stun:global.stun.twilio.com:3478'}
]

// Public community relay (Open Relay Project). Free and rate-limited – add your own TURN for reliability.
export const COMMUNITY_TURN: IceServer[] = [
  {urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject'},
  {urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject'},
  {urls: 'turns:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject'}
]

// Migrate the retired "biometric + PIN" mode to biometric (which always has PIN as fallback).
if ((settings.get().lockMode as string) === 'both') settings.set({lockMode: 'bio'})

// Migrate users upgrading from the previous teal default to the new Royal Plum default once.
if (!localStorage.getItem('onepair.purpleDefaultV1')) {
  if (settings.get().accent.toLowerCase() === '#0f5c56') settings.set({accent: ACCENTS[0]})
  localStorage.setItem('onepair.purpleDefaultV1', '1')
}

export const iceServers = (): IceServer[] => {
  const s = settings.get()
  return [...STUN_SERVERS, ...s.customIce, ...(s.useCommunityTurn ? COMMUNITY_TURN : [])]
}
