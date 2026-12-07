// Configuração pública do projeto Firebase (não é secreta: a proteção dos
// dados está no firestore.rules).
export const firebaseConfig = {
  apiKey: "AIzaSyBgyYLcz2k80d5-wKT2kKSc3C2fyMrKlPY",
  authDomain: "kart-garagem.firebaseapp.com",
  projectId: "kart-garagem",
  storageBucket: "kart-garagem.firebasestorage.app",
  messagingSenderId: "999913179362",
  appId: "1:999913179362:web:5ffc2c4f6d14a6621676bb",
};

export const configurado = () => Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);
