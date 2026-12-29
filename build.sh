#!/bin/bash
# Builds Gutter.apk. Ubuntu: sudo apt install openjdk-21-jdk-headless aapt apksigner zipalign dalvik-exchange android-sdk-platform-23 android-framework-res
set -e; cd "$(dirname "$0")"
SDK=/usr/lib/android-sdk/platforms/android-23/android.jar; FW=/usr/share/android-framework-res/framework-res.apk
rm -rf build/apk; mkdir -p build/apk/stub build/apk/cls
javac -nowarn -source 8 -target 8 -bootclasspath $SDK -d build/apk/stub stubs/android/webkit/*.java
javac -nowarn -source 8 -target 8 -bootclasspath $SDK -cp build/apk/stub -d build/apk/cls src/my/akumaru/gutter/*.java
dalvik-exchange --dex --min-sdk-version=26 --output=build/apk/classes.dex build/apk/cls
aapt package -f -M AndroidManifest.xml -S res -A assets -I $FW -F build/apk/raw.apk
(cd build/apk && aapt add raw.apk classes.dex >/dev/null)
zipalign -f 4 build/apk/raw.apk build/apk/aligned.apk
# Signing key and password stay out of git. Without them a new pair is made (the app must then be uninstalled before updating).
[ -f gutter.keystore ] && [ ! -f keystore.pass ] && { echo "Put the key password in keystore.pass"; exit 1; }
if [ ! -f gutter.keystore ]; then
  [ -f keystore.pass ] || (umask 077; openssl rand -hex 16 > keystore.pass)
  keytool -genkeypair -keystore gutter.keystore -storepass:file keystore.pass -alias gutter -keyalg RSA -keysize 2048 -validity 20000 -dname "CN=Gutter"
fi
apksigner sign --ks gutter.keystore --ks-pass file:keystore.pass --out Gutter.apk build/apk/aligned.apk
apksigner verify --min-sdk-version 26 Gutter.apk && ls -l Gutter.apk
