#include <Wire.h>
#include <LiquidCrystal_I2C.h>

// Agar aapke paas 16x2 LCD hai to (0x27, 16, 2) rakhein; address 0x3F bhi ho sakta hai
LiquidCrystal_I2C lcd(0x27, 16, 2);

const int GREEN_LED_PIN = 8;   // Apni green LED wali pin yahan set karein
String serialBuffer = "";
const unsigned long ALERT_HOLD_MS = 4500;
const unsigned long LED_STEP_MS = 90;

bool alertActive = false;
unsigned long alertStartedAt = 0;
bool ledPulseActive = false;
unsigned long ledPulseEndsAt = 0;
bool errorBlinkActive = false;
bool greenLedOn = false;
int errorBlinkTogglesRemaining = 0;
unsigned long nextLedToggleAt = 0;

void showScreen(const String& line1, const String& line2) {
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print(line1.substring(0, 16));
  lcd.setCursor(0, 1);
  lcd.print(line2.substring(0, 16));
}

void showScanning() {
  alertActive = false;
  ledPulseActive = false;
  errorBlinkActive = false;
  greenLedOn = false;
  errorBlinkTogglesRemaining = 0;
  digitalWrite(GREEN_LED_PIN, LOW);
  showScreen("SCANNING", "Ready for face");
}

void startAlert() {
  alertActive = true;
  alertStartedAt = millis();
  ledPulseActive = false;
}

void startPresentLed() {
  errorBlinkActive = false;
  errorBlinkTogglesRemaining = 0;
  greenLedOn = true;
  digitalWrite(GREEN_LED_PIN, HIGH);
  ledPulseActive = true;
  ledPulseEndsAt = millis() + 700;
}

void startErrorBlink() {
  ledPulseActive = false;
  errorBlinkActive = true;
  greenLedOn = false;
  errorBlinkTogglesRemaining = 10;
  nextLedToggleAt = millis();
  digitalWrite(GREEN_LED_PIN, LOW);
}

void updateLed(unsigned long now) {
  if (ledPulseActive && (long)(now - ledPulseEndsAt) >= 0) {
    ledPulseActive = false;
    greenLedOn = false;
    digitalWrite(GREEN_LED_PIN, LOW);
  }

  if (errorBlinkActive && (long)(now - nextLedToggleAt) >= 0) {
    greenLedOn = !greenLedOn;
    digitalWrite(GREEN_LED_PIN, greenLedOn ? HIGH : LOW);
    errorBlinkTogglesRemaining--;
    nextLedToggleAt = now + LED_STEP_MS;
    if (errorBlinkTogglesRemaining <= 0) {
      errorBlinkActive = false;
      greenLedOn = false;
      digitalWrite(GREEN_LED_PIN, LOW);
    }
  }
}

void handleCommand(String cmd) {
  cmd.trim();
  if (cmd.length() == 0) return;

  if (cmd == "SCAN|READY") {
    showScanning();
  } else if (cmd.startsWith("OK|")) {
    String studentName = cmd.substring(3);
    studentName.trim();
    if (studentName.length() == 0) studentName = "Student";

    showScreen("PRESENT", studentName);
    startAlert();
    startPresentLed();
  } else if (cmd.startsWith("ERR|")) {
    String reason = cmd.substring(4);
    reason.trim();
    if (reason.length() == 0) reason = "Not Found";

    showScreen("NOT MARKED", reason);
    startAlert();
    startErrorBlink();
  }
}

void updateAlert(unsigned long now) {
  if (alertActive && (unsigned long)(now - alertStartedAt) >= ALERT_HOLD_MS) {
    showScanning();
  }
}

void setup() {
  pinMode(GREEN_LED_PIN, OUTPUT);
  digitalWrite(GREEN_LED_PIN, LOW);

  Serial.begin(115200);
  lcd.init();
  lcd.backlight();
  showScreen("SYSTEM READY", "Waiting Scan...");
}

void loop() {
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    if (c == '\n') {
      handleCommand(serialBuffer);
      serialBuffer = "";
    } else if (c != '\r') {
      serialBuffer += c;
    }
  }

  unsigned long now = millis();
  updateLed(now);
  updateAlert(now);
}