import React, { useState, useRef, useEffect } from 'react';
import {
  SafeAreaView,
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  PermissionsAndroid,
  Platform,
  Keyboard,
  TouchableWithoutFeedback,
  Alert
} from 'react-native';

import { UserAgent, Registerer, Inviter, SessionState, Web } from 'sip.js';
import { registerGlobals } from 'react-native-webrtc';
// --- YENİ EKLENTİ: SES YÖNETİCİSİ ---
import InCallManager from 'react-native-incall-manager';

const AUDIO_CONSTRAINTS = {
  echoCancellation: true, // Eko İptali
  autoGainControl: true,  // Otomatik Ses Seviyesi
  noiseSuppression: true, // Gürültü Engelleme
  // Android'e özel WebRTC flagleri
  googEchoCancellation: true,
  googAutoGainControl: true,
  googNoiseSuppression: true,
  googHighpassFilter: true,
  googTypingNoiseDetection: true,
};

registerGlobals();

const WSS_PORT = '8088';

// --- MEVCUT NAT FIX HANDLER (DOKUNMUYORUZ) ---
class NatFixSessionDescriptionHandler extends Web.SessionDescriptionHandler {
  private targetIp: string;
  constructor(logger: any, mediaStreamFactory: any, options: any, targetIp: string) {
    super(logger, mediaStreamFactory, options);
    this.targetIp = targetIp;
  }
  getDescription(options: any, modifiers: any): Promise<any> {
    const ipCleaningModifier = (description: any) => {
      if (description && description.sdp) {
        const regex = /c=IN IP4 (.*)/g;
        description.sdp = description.sdp.replace(regex, `c=IN IP4 ${this.targetIp}`);
        description.sdp = description.sdp.replace(/a=candidate:(.*) typ host (.*)/g, '');
      }
      return Promise.resolve(description);
    };
    const newModifiers = modifiers ? [...modifiers, ipCleaningModifier] : [ipCleaningModifier];
    return super.getDescription(options, newModifiers);
  }
}

export default function App() {
  const [status, setStatus] = useState('Giriş Yapın');
  const [serverIp, setServerIp] = useState('');
  const [myExtension, setMyExtension] = useState('');
  const [targetNumber, setTargetNumber] = useState('');
  const [isRegistered, setIsRegistered] = useState(false);
  const [activeSession, setActiveSession] = useState<any>(null);

  // --- YENİ STATE: HOPARLÖR DURUMU ---
  const [isSpeakerOn, setIsSpeakerOn] = useState(false);

  const userAgentRef = useRef<UserAgent | null>(null);

  // Uygulama kapanırsa ses yöneticisini durdur
  useEffect(() => {
    return () => {
      InCallManager.stop();
    };
  }, []);

  // --- HOPARLÖRÜ AÇ/KAPA FONKSİYONU ---
  const toggleSpeaker = () => {
    const newStatus = !isSpeakerOn;

    if (newStatus) {
      // Hoparlöre geçerken sesi fulleme, ekoyu artırır
      InCallManager.setSpeakerphoneOn(true);
      InCallManager.setForceSpeakerphoneOn(true);
    } else {
      InCallManager.setSpeakerphoneOn(false);
      InCallManager.setForceSpeakerphoneOn(false);
    }

    setIsSpeakerOn(newStatus);
  };

  const requestPermissions = async () => {
    if (Platform.OS === 'android') {
      const granted = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        PermissionsAndroid.PERMISSIONS.CAMERA,
      ]);
      return granted['android.permission.RECORD_AUDIO'] === PermissionsAndroid.RESULTS.GRANTED;
    }
    return true;
  };

  const handleLogin = async () => {
    Keyboard.dismiss();
    if (!serverIp || !myExtension) return;

    const hasPermission = await requestPermissions();
    if (!hasPermission) return;

    setStatus('Bağlanılıyor...');

    try {
      const uri = UserAgent.makeURI(`sip:${myExtension}@${serverIp}`);
      if (!uri) return;

      const userAgentOptions = {
        authorizationPassword: '1234',
        authorizationUsername: myExtension,
        displayName: myExtension,
        contactName: myExtension,
        transportOptions: { server: `ws://${serverIp}:${WSS_PORT}/ws` },
        uri: uri,
        sessionDescriptionHandlerFactory: (session: any, options: any) => {
          const logger = session.userAgent.getLogger('sip.SessionDescriptionHandler');
          const mediaStreamFactory = Web.defaultMediaStreamFactory();
          return new NatFixSessionDescriptionHandler(logger, mediaStreamFactory, options, serverIp);
        },
        sessionDescriptionHandlerFactoryOptions: {
          peerConnectionOptions: { rtcConfiguration: { iceServers: [] } },
        }
      } as any;

      const userAgent = new UserAgent(userAgentOptions);
      userAgentRef.current = userAgent;

      await userAgent.start();
      const registerer = new Registerer(userAgent);
      await registerer.register();

      userAgent.delegate = {
        onInvite: (invitation) => {
          console.log('Gelen arama var!');

          // --- SESİ BAŞLAT ---
          InCallManager.start({ media: 'audio' });
          InCallManager.setKeepScreenOn(true);

          // BURASI DEĞİŞTİ: Cevap verirken de constraint gönderiyoruz
          const acceptOptions = {
            sessionDescriptionHandlerOptions: {
              constraints: {
                audio: AUDIO_CONSTRAINTS,
                video: false
              }
            }
          };

          invitation.accept(acceptOptions);
          setActiveSession(invitation);
          setStatus('Gelen Arama Cevaplandı 🟢');
          setupSessionListeners(invitation);
        }
      };

      setStatus(`Hazır: ${myExtension}`);
      setIsRegistered(true);

    } catch (error) {
      setStatus('Hata: ' + error);
    }
  };

  const setupSessionListeners = (session: any) => {
    session.stateChange.addListener((newState: any) => {
      if (newState === SessionState.Established) {
        setStatus('Görüşme Sürüyor 🟢');
        // Varsayılan olarak ahizeyi kullan
        InCallManager.setSpeakerphoneOn(false);
        setIsSpeakerOn(false);
      } else if (newState === SessionState.Terminated) {
        setStatus(`Hazır: ${myExtension}`);
        setActiveSession(null);
        // --- YENİ: ARAMA BİTİNCE SESİ KAPAT ---
        InCallManager.stop();
      }
    });
  };

  const startCall = async () => {
    Keyboard.dismiss();
    if (!userAgentRef.current || !targetNumber) return;

    setStatus(`${targetNumber} aranıyor...`);
    const target = UserAgent.makeURI(`sip:${targetNumber}@${serverIp}`);
    if (!target) return;

    // --- SESİ BAŞLAT (Eko iptali için önemli) ---
    InCallManager.start({ media: 'audio' });
    InCallManager.setKeepScreenOn(true); // Ekran kapanmasın

    const inviter = new Inviter(userAgentRef.current, target);
    setupSessionListeners(inviter);
    setActiveSession(inviter);

    inviter.invite({
      sessionDescriptionHandlerOptions: {
        constraints: {
          audio: AUDIO_CONSTRAINTS,
          video: false
        }
      }
    }).catch((error) => {
      setStatus('Arama Başlatılamadı: ' + error);
      InCallManager.stop();
    });
  };

  const endCall = () => {
    if (activeSession) {
      if (activeSession.state === SessionState.Established) {
        activeSession.bye();
      } else {
        activeSession.cancel();
      }
      setActiveSession(null);
      // --- SESİ DURDUR ---
      InCallManager.stop();
    }
  };

  return (
    <TouchableWithoutFeedback onPress={Keyboard.dismiss}>
      <SafeAreaView style={styles.container}>
        <View style={styles.header}>
          <Text style={styles.title}>SIP Phone (Final)</Text>
          <Text style={styles.statusText}>{status}</Text>
        </View>

        <View style={styles.content}>
          {!isRegistered ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Giriş Yap</Text>
              <Text style={styles.label}>Sunucu IP:</Text>
              <TextInput style={styles.input} placeholder="192.168.1.XX" value={serverIp} onChangeText={setServerIp} keyboardType="decimal-pad" />
              <Text style={styles.label}>Numaran:</Text>
              <TextInput style={styles.input} placeholder="1001" value={myExtension} onChangeText={setMyExtension} keyboardType="numeric" />
              <TouchableOpacity style={[styles.button, styles.loginButton]} onPress={handleLogin}><Text style={styles.btnText}>BAĞLAN</Text></TouchableOpacity>
            </View>
          ) : (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>{myExtension} -- {targetNumber}</Text>
              <TextInput style={styles.input} placeholder="Aranacak No" value={targetNumber} onChangeText={setTargetNumber} keyboardType="numeric" />

              {!activeSession ? (
                <TouchableOpacity style={[styles.button, styles.callButton]} onPress={startCall}><Text style={styles.btnText}>ARA 📞</Text></TouchableOpacity>
              ) : (
                <View>
                  {/* --- YENİ: HOPARLÖR BUTONU --- */}
                  <TouchableOpacity
                    style={[styles.button, isSpeakerOn ? styles.speakerOn : styles.speakerOff]}
                    onPress={toggleSpeaker}
                  >
                    <Text style={styles.btnText}>
                      {isSpeakerOn ? 'HOPARLÖR KAPAT 🔇' : 'HOPARLÖR AÇ 🔊'}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity style={[styles.button, styles.hangupButton]} onPress={endCall}>
                    <Text style={styles.btnText}>KAPAT 🔴</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          )}
        </View>
      </SafeAreaView>
    </TouchableWithoutFeedback>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#eceff1' },
  header: { padding: 20, backgroundColor: '#37474F', alignItems: 'center' },
  title: { fontSize: 24, color: 'white', fontWeight: 'bold' },
  statusText: { color: '#B0BEC5', marginTop: 5, fontSize: 14 },
  content: { flex: 1, padding: 20, justifyContent: 'center' },
  card: { backgroundColor: 'white', padding: 20, borderRadius: 15, elevation: 4 },
  cardTitle: { fontSize: 22, fontWeight: 'bold', marginBottom: 20, textAlign: 'center', color: '#455A64' },
  label: { fontSize: 16, marginBottom: 8, color: '#546E7A', fontWeight: '600' },
  input: { backgroundColor: '#F5F7F9', padding: 15, borderRadius: 10, fontSize: 18, marginBottom: 20, borderWidth: 1, borderColor: '#CFD8DC', color: '#37474F' },
  button: { padding: 16, borderRadius: 10, alignItems: 'center', marginTop: 10 },
  loginButton: { backgroundColor: '#2196F3' },
  callButton: { backgroundColor: '#4CAF50' },
  hangupButton: { backgroundColor: '#F44336' },
  speakerOn: { backgroundColor: '#FF9800' }, // Turuncu
  speakerOff: { backgroundColor: '#607D8B' }, // Gri
  btnText: { color: 'white', fontSize: 18, fontWeight: 'bold' },
});