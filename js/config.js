// Configuração pública do projeto Firebase (não é secreta: a proteção dos
// dados está no firestore.rules). Preenchida depois de criar o projeto.
export const firebaseConfig = {
  apiKey: "",
  authDomain: "",
  projectId: "",
  storageBucket: "",
  messagingSenderId: "",
  appId: "",
};

export const configurado = () => Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);
