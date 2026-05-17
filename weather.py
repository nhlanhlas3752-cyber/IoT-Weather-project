import os
import serial
import numpy as np
import speech_recognition as sr
import firebase_admin
from firebase_admin import credentials, db
from sklearn.linear_model import LinearRegression
from datetime import datetime

# Arduino setup
try:
    arduino = serial.Serial('COM4', 9600)
except serial.SerialException as e:
    print(f"ERROR: Could not open COM4 - {e}")
    print("Check that: 1) Arduino is plugged in, 2) Arduino IDE Serial Monitor is closed, 3) COM4 is the correct port.")
    exit(1)

# Firebase setup
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
cred = credentials.Certificate(os.path.join(BASE_DIR, "iot-weather-system-b3b79-firebase-adminsdk-fbsvc-b673efd05d.json"))
firebase_admin.initialize_app(cred, {
    'databaseURL': 'https://iot-weather-system-b3b79-default-rtdb.firebaseio.com/'
})
ref = db.reference('weather_data')

# Store data for AI prediction
temperature_history = []
time_steps = []

# -----------------------------
# VOICE COMMAND FUNCTION
# -----------------------------

def listen_for_command():
    recognizer = sr.Recognizer()
    with sr.Microphone() as source:
        print("Listening...")
        audio = recognizer.listen(source)
    try:
        command = recognizer.recognize_google(audio)
        print("You said:", command)
        return command.lower()

    except:
        print("Could not understand voice")
        return ""

# -----------------------------
# AI PREDICTION FUNCTION
# -----------------------------


def predict_temperature():

    if len(temperature_history) < 5:
        print("Not enough data for prediction")
        return

    X = np.array(time_steps).reshape(-1, 1)
    y = np.array(temperature_history)

    model = LinearRegression()
    model.fit(X, y)

    next_time = np.array([[len(time_steps)]])

    prediction = model.predict(next_time)

    print("Predicted Next Temperature:", round(prediction[0], 2), "°C")

# -----------------------------
# MAIN LOOP
# -----------------------------

counter = 0

while True:

    if arduino.in_waiting > 0:

        data = arduino.readline().decode().strip()

        print("Sensor Data:", data)

        try:
            temperature, humidity = data.split(',')

            temperature = float(temperature)
            humidity = float(humidity)

            current_time = datetime.now().strftime("%H:%M:%S")

            firebase_data = {
                "temperature": temperature,
                "humidity": humidity,
                "time": current_time
            }

            ref.push(firebase_data)

            print("Uploaded to Firebase")

            # Store for AI prediction
            temperature_history.append(temperature)
            time_steps.append(counter)
            counter += 1

            # Voice Command
            command = listen_for_command()

            if "predict" in command:
                predict_temperature()

        except Exception as e:
            print(f"Invalid data received: '{data}' — Error: {e}")
