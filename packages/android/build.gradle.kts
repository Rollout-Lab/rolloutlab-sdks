import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.dsl.KotlinVersion

plugins {
    kotlin("jvm") version "2.5.0"
    id("com.vanniktech.maven.publish") version "0.37.0"
}

group = property("GROUP") as String
version = property("VERSION_NAME") as String

kotlin {
    explicitApi()
    // Apps on Kotlin 2.2 or later can use the SDK: compile against the 2.2 language, API and standard library.
    coreLibrariesVersion = "2.2.21"
    compilerOptions {
        languageVersion.set(KotlinVersion.KOTLIN_2_2)
        apiVersion.set(KotlinVersion.KOTLIN_2_2)
        // Android (minSdk 23 with desugaring off) runs Java 8 bytecode.
        jvmTarget.set(JvmTarget.JVM_1_8)
        freeCompilerArgs.add("-Xjdk-release=1.8")
    }
}

java {
    sourceCompatibility = JavaVersion.VERSION_1_8
    targetCompatibility = JavaVersion.VERSION_1_8
}

dependencies {
    api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
    // Android framework classes (Application, SharedPreferences) for the Android helpers. Supplied by the device at runtime.
    compileOnly("com.google.android:android:4.1.1.4")

    testImplementation(kotlin("test"))
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
    // Interfaces only (ActivityLifecycleCallbacks), so the lifecycle helper can be tested on the JVM.
    testImplementation("com.google.android:android:4.1.1.4")
}

tasks.test {
    useJUnitPlatform()
    systemProperty("rolloutlab.sdkCases", file("../dart/test/fixtures/sdk_cases.json").absolutePath)
    testLogging { events("failed"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}

mavenPublishing {
    publishToMavenCentral()
    // Maven Central needs signed artifacts; local builds (publishToMavenLocal) skip signing when no key is set.
    if (providers.gradleProperty("signingInMemoryKey").isPresent) signAllPublications()
    coordinates(group as String, property("POM_ARTIFACT_ID") as String, version as String)
    pom {
        name.set("Rollout Lab Android SDK")
        description.set("Feature flags, percentage rollouts and experiments for native Android apps, in Kotlin.")
        url.set("https://rolloutlab.dev/docs/android/")
        inceptionYear.set("2026")
        licenses {
            license {
                name.set("MIT License")
                url.set("https://opensource.org/licenses/MIT")
                distribution.set("repo")
            }
        }
        developers {
            developer {
                id.set("rolloutlab")
                name.set("Rollout Lab")
                url.set("https://rolloutlab.dev")
            }
        }
        issueManagement {
            system.set("GitHub")
            url.set("https://github.com/Rollout-Lab/rolloutlab-sdks/issues")
        }
        scm {
            url.set("https://github.com/Rollout-Lab/rolloutlab-sdks/tree/main/packages/android")
            connection.set("scm:git:https://github.com/Rollout-Lab/rolloutlab-sdks.git")
            developerConnection.set("scm:git:ssh://git@github.com/Rollout-Lab/rolloutlab-sdks.git")
        }
    }
}
