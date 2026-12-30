import type {CapacitorConfig} from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'app.onepair.p2p',
  appName: 'OnePair',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    backgroundColor: '#130f1a'
  },
  plugins: {
    LocalNotifications: {
      smallIcon: 'ic_stat_heart',
      iconColor: '#6b3fa0'
    }
  }
}

export default config
