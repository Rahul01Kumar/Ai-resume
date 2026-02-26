# AI Resume Analyzer & Interview Prep

A web application that analyzes resumes and generates personalized interview questions using OpenAI's GPT-4 and Whisper models.

## Features
- **Resume Analysis**: Upload a PDF/TXT/DOCX or paste text to generate 10 interview questions.
- **Voice Interview**: Practice answering questions using voice recording or typing.
- **AI Evaluation**: Get detailed feedback and scores in 5 domains (Technical, Problem Solving, Communication, Relevance, Confidence).
- **Fallback Mode**: Works even without an API key using local heuristics (though limited).

## Setup
1. **API Key**: 
   - Open the `.env` file.
   - Replace `your_key_here` with your actual OpenAI API key.
2. **Install Dependencies**:
   ```bash
   npm install
   ```
3. **Start the Server**:
   ```bash
   npm run dev
   ```
4. **Access the App**:
   Open [http://localhost:3000](http://localhost:3000) in your browser.

## Troubleshooting
- **API Key Failing**: Ensure your `.env` file contains `OPENAI_API_KEY=sk-...` without extra spaces or unusual characters. The server logs will confirm if the key is detected.
- **Recording Error**: 
  - Ensure you are using a modern browser (Chrome/Edge/Safari).
  - Grant microphone permissions when prompted.
  - If "Speech Recognition" is not supported, the app will automatically fall back to standard audio recording and transcribe it via Whisper.
- **Transcription Error**: This often happens if the API key is missing or invalid, as audio transcription requires a valid OpenAI connection.
