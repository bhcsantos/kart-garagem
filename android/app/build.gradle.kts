plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Chave de assinatura: vem dos segredos do GitHub Actions. Sem ela, usa a chave de testes.
val chave: String? = System.getenv("CHAVE_FICHEIRO")

android {
    namespace = "pt.kartgarage.app"
    compileSdk = 35
    defaultConfig {
        applicationId = "pt.kartgarage.app"
        minSdk = 29 // WifiNetworkSpecifier (Android 10)
        targetSdk = 34
        versionCode = (System.getenv("VERSAO") ?: "1").toInt()
        versionName = "1.$versionCode"
    }
    signingConfigs {
        if (chave != null) create("fixa") {
            storeFile = file(chave)
            storeType = "PKCS12"
            storePassword = System.getenv("CHAVE_SENHA")
            keyAlias = "kartgarage"
            keyPassword = System.getenv("CHAVE_SENHA")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName(if (chave != null) "fixa" else "debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    testImplementation("junit:junit:4.13.2")
}
