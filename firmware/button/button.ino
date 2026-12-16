// Botão do replay — ESP32 no Pi por USB (serial 115200).
//
// Gatilhos:
//   - RXB6 433 MHz (DATA → RF_PIN): RF <code> + BTN <code>
//   - botão fio NA (opcional, ENABLE_WIRE_BUTTON): BTN sem código
//   - Serial "T" + Enter (debug)
//
// Protocolo (igual ao agent):
//   ESP → Pi: BTN, BTN <rf>, RF <rf>, HB (10s),
//             INFO FW=<versão> UP=<s ligado> RESET=<motivo> RF=<sinais ouvidos> (no boot e a cada 60 s;
//             firmware ≥ 1.1.0; RF ≥ 1.2.0 — contador parado com controles sendo apertados = receptor surdo)
//   Pi → ESP: ACK, REC, OK, ERR, BUSY
//
// Ligação RXB6:
//   VCC → VIN (5V) ou 3V3 | GND → GND | DATA → GPIO 27 | ANT → fio ~17 cm
//
// Lib: Biblioteca Arduino "rc-switch" (sui77)
//
// NOTA: GPIO4 no ESP32 é Touch0 — digitalRead sem fio gera falso LOW
// (mão/controle perto da placa) → "BTN" puro. Por isso wire button
// fica OFF por default; se ligar, use GPIO não-touch (ex. 16).

#include <Arduino.h>
#include <RCSwitch.h>
#include <esp_system.h>

// Versão deste firmware — vai pro painel (Pi › Botão). Suba a cada mudança.
#define FW_VERSION "1.2.0"

#ifndef ENABLE_WIRE_BUTTON
#define ENABLE_WIRE_BUTTON 0
#endif

// Só usado se ENABLE_WIRE_BUTTON=1. Não usar GPIO touch (0,2,4,12,13,14,15,27,32,33).
const int BUTTON_PIN = 16;
const int LED_PIN = 2;
const int RF_PIN = 27;  // DATA do RXB6

const unsigned long DEBOUNCE_MS = 50;
const unsigned long RF_COOLDOWN_MS = 400;  // controles mandam rajada
const unsigned long HB_EVERY_MS = 10000;
const unsigned long REPLY_TIMEOUT_MS = 2000;
const unsigned long RECORDING_TIMEOUT_MS = 60000;
const unsigned long FEEDBACK_MS = 1500;
const unsigned long HOST_TIMEOUT_MS = 3 * HB_EVERY_MS + 2000;
const unsigned long INFO_EVERY_MS = 60000;

enum State { READY, WAITING_REPLY, RECORDING, SHOW_OK, SHOW_ERR, NO_HOST };

RCSwitch rx = RCSwitch();

State state = NO_HOST;
unsigned long stateSince = 0;
unsigned long lastHb = 0;
unsigned long lastInfo = 0;
unsigned long rfHeard = 0;  // sinais de rádio decodificados desde o boot (vai no INFO)
unsigned long lastHostMsg = 0;
unsigned long lastRfTrigger = 0;

int lastReading = HIGH;
int stableLevel = HIGH;
unsigned long lastChange = 0;

String line;

void setState(State next) {
  state = next;
  stateSince = millis();
}

void triggerPress() { triggerPressCode(0); }

// Motivo do último reset (diz se travou — PANIC/WDT —, faltou energia — BROWNOUT — ou só religou).
const char *resetReason() {
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return "POWERON";
    case ESP_RST_EXT: return "EXT";
    case ESP_RST_SW: return "SW";
    case ESP_RST_PANIC: return "PANIC";
    case ESP_RST_INT_WDT: return "INT_WDT";
    case ESP_RST_TASK_WDT: return "TASK_WDT";
    case ESP_RST_WDT: return "WDT";
    case ESP_RST_DEEPSLEEP: return "DEEPSLEEP";
    case ESP_RST_BROWNOUT: return "BROWNOUT";
    case ESP_RST_SDIO: return "SDIO";
    default: return "UNKNOWN";
  }
}

void sendInfo() {
  Serial.print("INFO FW=");
  Serial.print(FW_VERSION);
  Serial.print(" UP=");
  Serial.print(millis() / 1000);
  Serial.print(" RESET=");
  Serial.print(resetReason());
  Serial.print(" RF=");
  Serial.println(rfHeard);
}

void triggerPressCode(unsigned long rfCode) {
  // Só bloqueia se já há aperto em voo. SHOW_ERR/SHOW_OK/READY/NO_HOST podem retornar.
  // (Falso BTN no touch pin deixava SHOW_ERR e engolia o BTN <code> do RF.)
  if (state == WAITING_REPLY || state == RECORDING) return;
  if (rfCode) {
    Serial.print("BTN ");
    Serial.println(rfCode);
  } else {
    Serial.println("BTN");
  }
  setState(WAITING_REPLY);
}

void handleLine(const String &msg) {
  lastHostMsg = millis();
  if (msg == "ACK") {
    if (state == NO_HOST) setState(READY);
  } else if (msg == "REC") setState(RECORDING);
  else if (msg == "OK") setState(SHOW_OK);
  else if (msg == "ERR" || msg == "BUSY") setState(SHOW_ERR);
}

void readSerial() {
  while (Serial.available()) {
    char ch = (char)Serial.read();
    if (ch == '\r') continue;
    if (ch == '\n') {
      line.trim();
      line.toUpperCase();
      if (line == "T") triggerPress();
      else if (line.length()) handleLine(line);
      line = "";
    } else if (line.length() < 32) {
      line += ch;
    }
  }
}

bool buttonPressed() {
  int reading = digitalRead(BUTTON_PIN);
  if (reading != lastReading) {
    lastChange = millis();
    lastReading = reading;
  }
  if (millis() - lastChange > DEBOUNCE_MS && reading != stableLevel) {
    stableLevel = reading;
    return stableLevel == LOW;
  }
  return false;
}

void pollRf() {
  if (!rx.available()) return;
  unsigned long code = rx.getReceivedValue();
  unsigned int bits = rx.getReceivedBitlength();
  rx.resetAvailable();
  if (code == 0 || bits < 8) return;
  rfHeard++;

  // RF <code> = learn mode no agent; BTN <code> = disparo
  Serial.print("RF ");
  Serial.println(code);

  if (millis() - lastRfTrigger < RF_COOLDOWN_MS) return;
  lastRfTrigger = millis();
  triggerPressCode(code);
}

void updateLed() {
  unsigned long t = millis() - stateSince;
  bool on = true;
  switch (state) {
    case READY:
      on = true;
      break;
    case WAITING_REPLY:
    case RECORDING:
      on = (t / 125) % 2 == 0;
      break;
    case SHOW_OK:
      on = t < 2000 ? true : ((t - 2000) / 300) % 2 == 0;
      break;
    case SHOW_ERR:
      on = (t / 60) % 2 == 0;
      break;
    case NO_HOST:
      on = false;
      break;
  }
  digitalWrite(LED_PIN, on ? HIGH : LOW);
}

void updateTimeouts() {
  unsigned long t = millis() - stateSince;
  if (state == WAITING_REPLY && t > REPLY_TIMEOUT_MS) setState(NO_HOST);
  else if (state == RECORDING && t > RECORDING_TIMEOUT_MS) setState(SHOW_ERR);
  else if (state == SHOW_OK && t > 2000 + 6 * 300) setState(READY);
  else if (state == SHOW_ERR && t > FEEDBACK_MS) setState(READY);
  else if (state == READY && millis() - lastHostMsg > HOST_TIMEOUT_MS) setState(NO_HOST);
}

void setup() {
#if ENABLE_WIRE_BUTTON
  pinMode(BUTTON_PIN, INPUT_PULLUP);
#endif
  pinMode(LED_PIN, OUTPUT);
  Serial.begin(115200);
  rx.enableReceive(RF_PIN);
  setState(NO_HOST);
  lastHb = millis() - HB_EVERY_MS;
  lastInfo = millis() - INFO_EVERY_MS;  // 1º INFO logo no boot
}

void loop() {
  readSerial();
  pollRf();
#if ENABLE_WIRE_BUTTON
  if (buttonPressed()) triggerPress();
#endif

  if (millis() - lastHb > HB_EVERY_MS) {
    Serial.println("HB");
    lastHb = millis();
  }
  if (millis() - lastInfo > INFO_EVERY_MS) {
    sendInfo();
    lastInfo = millis();
  }

  updateTimeouts();
  updateLed();
  delay(2);
}
