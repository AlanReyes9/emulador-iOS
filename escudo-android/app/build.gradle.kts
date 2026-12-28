plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.escudo"
    compileSdk = 35
    ndkVersion = "27.2.12479018"

    defaultConfig {
        applicationId = "app.escudo"
        minSdk = 29
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
        externalNativeBuild { ndkBuild { targets += "hev-socks5-tunnel" } }
    }
    externalNativeBuild { ndkBuild { path = file("../native/hev-socks5-tunnel/Android.mk") } }

    // La clave de firma nunca está en el repositorio: se indica por variables de entorno.
    val keystore = System.getenv("ESCUDO_KEYSTORE")
    if (keystore != null) {
        signingConfigs.create("release") {
            storeFile = file(keystore)
            storePassword = System.getenv("ESCUDO_KEYSTORE_PASSWORD")
            keyAlias = "escudo"
            keyPassword = System.getenv("ESCUDO_KEYSTORE_PASSWORD")
        }
        buildTypes.getByName("release").signingConfig = signingConfigs.getByName("release")
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies { testImplementation("junit:junit:4.13.2") }
