const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const multer = require('multer');
const pdfModule = require('pdf-parse');
const pdf = (pdfModule && (pdfModule.default || pdfModule.pdf)) || pdfModule;
const fs = require('fs');
const path = require('path');
const { OpenAI } = require('openai');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Initialize OpenAI
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY || 'your-openai-api-key-here'
});

// Validate OpenAI API key early to surface clear errors
if (!process.env.OPENAI_API_KEY || process.env.OPENAI_API_KEY === 'your-openai-api-key-here') {
  console.warn('⚠️ OPENAI_API_KEY is missing or invalid. Set it in your .env file.');
}

// Middleware
app.use(cors());
app.use(bodyParser.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = 'uploads/';
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir);
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    cb(null, Date.now() + '-' + file.originalname);
  }
});

const upload = multer({ 
  storage: storage,
  fileFilter: function (req, file, cb) {
    if (file.mimetype === 'application/pdf' || 
        file.mimetype === 'text/plain' || 
        file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF, TXT, and DOCX files are allowed!'), false);
    }
  },
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB limit
  }
});

// Separate multer instance for audio uploads
const audioUpload = multer({
  storage: storage,
  fileFilter: function (req, file, cb) {
    const allowed = [
      'audio/webm',
      'audio/wav',
      'audio/mpeg',
      'audio/mp3',
      'audio/ogg',
      'video/webm'
    ];
    if (allowed.includes(file.mimetype) || file.mimetype.startsWith('audio/')) {
      cb(null, true);
    } else {
      cb(new Error('Only audio files (webm/wav/mp3/ogg) are allowed!'), false);
    }
  },
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB limit for audio to keep uploads fast
  }
});

// Extract text from PDF
async function extractTextFromPDF(filePath) {
  try {
    const dataBuffer = fs.readFileSync(filePath);
    const data = await pdf(dataBuffer);
    return data.text;
  } catch (error) {
    throw new Error('Error reading PDF file: ' + error.message);
  }
}

// Extract text from TXT
function extractTextFromTXT(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new Error('Error reading text file: ' + error.message);
  }
}

// AI-powered resume analysis
async function analyzeResumeWithAI(resumeText, userName, jobRole = 'Software Engineer') {
  try {
    const prompt = `
    Analyze the following resume for ${userName} and generate 10 relevant interview questions.
    
    RESUME CONTENT:
    ${resumeText}
    
    JOB ROLE: ${jobRole}
    
    Please generate 10 specific, relevant interview questions based on:
    1. Technical skills mentioned in the resume
    2. Work experience and projects
    3. Education and certifications
    4. Soft skills and achievements
    
    Return the questions as a JSON array of strings.
    
    Example format:
    ["Question 1", "Question 2", "Question 3"]
    `;

    const completion = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content: "You are an expert HR professional and technical interviewer. Generate relevant, specific interview questions based on resume content."
        },
        {
          role: "user",
          content: prompt
        }
      ],
      temperature: 0.7,
      max_tokens: 1500
    });

    const response = completion.choices[0].message.content;
    
    // Parse JSON response
    try {
      const questions = JSON.parse(response);
      return questions;
    } catch (parseError) {
      // If JSON parsing fails, extract questions from text
      const lines = response.split('\n').filter(line => 
        line.trim().length > 10 && 
        (line.includes('?') || line.match(/^\d+\./))
      );
      
      return lines.map(line => 
        line.replace(/^\d+\.\s*/, '').trim()
      ).slice(0, 10);
    }
  } catch (error) {
    console.error('AI Analysis Error:', error);
    // Graceful fallback: generate questions locally on failure (e.g., 429 quota exceeded)
    return generateFallbackQuestions(resumeText, userName, jobRole);
  }
}

function generateFallbackQuestions(resumeText, userName, jobRole) {
  const name = userName || 'the candidate';
  const role = jobRole || 'the role';
  const hints = [];
  try {
    const lower = (resumeText || '').toLowerCase();
    if (lower.includes('javascript') || lower.includes('js')) hints.push('JavaScript');
    if (lower.includes('python')) hints.push('Python');
    if (lower.includes('react')) hints.push('React');
    if (lower.includes('node')) hints.push('Node.js');
    if (lower.includes('aws')) hints.push('AWS');
    if (lower.includes('azure')) hints.push('Azure');
    if (lower.includes('docker')) hints.push('Docker');
    if (lower.includes('kubernetes')) hints.push('Kubernetes');
    if (lower.includes('sql')) hints.push('SQL');
    if (lower.includes('microservice')) hints.push('Microservices');
  } catch {}

  const techHint = hints.slice(0, 3).join(', ') || 'your primary technologies';
  return [
    `Can you summarize your most relevant experience for ${role}, ${name}?`,
    `Which projects best demonstrate your expertise in ${techHint}? What was your role?`,
    `Describe a technically challenging problem you solved and your approach.`,
    `How do you ensure code quality (testing, reviews, linters, CI/CD)?`,
    `Tell me about a time you optimized performance. What metrics improved?`,
    `How do you design scalable systems? Walk through a recent architecture decision.`,
    `Share a mistake you made in a project and what you learned from it.`,
    `How do you collaborate across teams and handle conflicting priorities?`,
    `What trade-offs did you consider in your most recent major implementation?`,
    `What skills are you currently developing to grow toward ${role}?`
  ];
}

// AI-powered answer evaluation
async function evaluateAnswersWithAI(questions, answers, resumeText) {
  try {
    // Hard guard: if no answers provided, return a strict low evaluation
    const answeredCount = (answers || []).filter(a => typeof a === 'string' && a.trim().length > 0).length;
    const totalCount = (questions || []).length || 0;
    if (answeredCount === 0) {
      return generateStrictNoAnswerEvaluation();
    }

    const evaluationPrompt = `
    Evaluate the interview answers based on the candidate's resume and provide scores.
    
    RESUME CONTENT:
    ${resumeText}
    
    INTERVIEW QUESTIONS AND ANSWERS:
    ${questions.map((q, i) => `
    Question ${i + 1}: ${q}
    Answer: ${answers[i] || 'No answer provided'}
    `).join('\n')}
    
    Please evaluate and provide scores in these domains (1-10 scale):
    1. Technical Skills - Understanding of technical concepts and tools
    2. Problem Solving - Analytical thinking and solution approach
    3. Communication - Clarity, structure, and articulation
    4. Experience Relevance - How well experience matches requirements
    5. Confidence - Presentation and self-assurance
    
    Provide specific feedback for each domain and an overall score.
    
    Return in this JSON format:
    {
      "overallScore": 7.5,
      "domainScores": [
        {
          "domain": "Technical Skills",
          "score": 8.0,
          "feedback": "Specific feedback here..."
        },
        {
          "domain": "Problem Solving", 
          "score": 7.0,
          "feedback": "Specific feedback here..."
        },
        {
          "domain": "Communication",
          "score": 7.5,
          "feedback": "Specific feedback here..."
        },
        {
          "domain": "Experience Relevance",
          "score": 8.0,
          "feedback": "Specific feedback here..."
        },
        {
          "domain": "Confidence",
          "score": 7.0,
          "feedback": "Specific feedback here..."
        }
      ],
      "summary": "Overall feedback summary..."
    }
    `;

    const completion = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        {
          role: "system",
          content: "You are an expert interview evaluator. Provide fair, constructive feedback and accurate scores."
        },
        {
          role: "user",
          content: evaluationPrompt
        }
      ],
      temperature: 0.5,
      max_tokens: 2000
    });

    const response = completion.choices[0].message.content;
    
    try {
      const parsed = JSON.parse(response);
      // Post-process: if very few answers, cap scores conservatively
      if (answeredCount / Math.max(totalCount, 1) < 0.3) {
        return applyConservativeCap(parsed);
      }
      return parsed;
    } catch (parseError) {
      // Fallback evaluation if JSON parsing fails
      return generateFallbackEvaluation({ answeredCount, totalCount });
    }
  } catch (error) {
    console.error('AI Evaluation Error:', error);
    return generateFallbackEvaluation({ answeredCount: (answers || []).filter(a => typeof a === 'string' && a.trim().length > 0).length, totalCount: (questions || []).length || 0 });
  }
}

// Fallback evaluation if AI fails
function generateFallbackEvaluation(context = {}) {
  const answeredCount = context.answeredCount || 0;
  const totalCount = context.totalCount || 0;
  const answeredRatio = totalCount > 0 ? (answeredCount / totalCount) : 0;
  const domains = [
    "Technical Skills",
    "Problem Solving", 
    "Communication",
    "Experience Relevance",
    "Confidence"
  ];
  
  // Heuristic: penalize if few or no answers
  let minScore = 6, maxScore = 9, feedbackPrefix = 'Good performance in';
  if (answeredRatio === 0) {
    minScore = 1; maxScore = 2; feedbackPrefix = 'No answers were provided for';
  } else if (answeredRatio < 0.3) {
    minScore = 2; maxScore = 4; feedbackPrefix = 'Insufficient answers to assess';
  } else if (answeredRatio < 0.6) {
    minScore = 4; maxScore = 6; feedbackPrefix = 'Partial answers provided for';
  }

  const domainScores = domains.map(domain => ({
    domain,
    score: Math.round((Math.random() * (maxScore - minScore) + minScore) * 10) / 10,
    feedback: `${feedbackPrefix} ${domain.toLowerCase()}. Provide complete, detailed responses for a fair assessment.`
  }));
  
  const overallScore = domainScores.reduce((sum, item) => sum + item.score, 0) / domainScores.length;
  
  return {
    overallScore: Math.round(overallScore * 10) / 10,
    domainScores,
    summary: answeredRatio === 0
      ? "No answers were provided. Please answer the questions to receive a fair and accurate evaluation."
      : (answeredRatio < 0.3
        ? "Too few answers to fairly evaluate. Please provide more complete responses."
        : "Overall reasonable performance. Provide more detailed answers for a stronger evaluation.")
  };
}

// Strict evaluation returned when there are zero answers
function generateStrictNoAnswerEvaluation() {
  const low = 1.0;
  const domains = [
    { domain: "Technical Skills", score: low, feedback: "No answers provided. Unable to assess technical skills." },
    { domain: "Problem Solving", score: low, feedback: "No answers provided. Unable to assess problem-solving." },
    { domain: "Communication", score: low, feedback: "No answers provided. Unable to assess communication." },
    { domain: "Experience Relevance", score: low, feedback: "No answers provided. Unable to assess relevance." },
    { domain: "Confidence", score: low, feedback: "No answers provided. Unable to assess confidence." }
  ];
  return {
    overallScore: low,
    domainScores: domains,
    summary: "No answers were submitted. Please answer the questions to receive an evaluation."
  };
}

// Cap any overly optimistic scores if very few answers were provided
function applyConservativeCap(evaluation) {
  try {
    const capped = { ...evaluation };
    if (typeof capped.overallScore === 'number') {
      capped.overallScore = Math.min(capped.overallScore, 4.0);
    }
    if (Array.isArray(capped.domainScores)) {
      capped.domainScores = capped.domainScores.map(d => ({
        domain: d.domain,
        score: Math.min(typeof d.score === 'number' ? d.score : 4.0, 4.0),
        feedback: (d.feedback || 'Insufficient answers to evaluate fairly.')
      }));
    }
    capped.summary = capped.summary || 'Insufficient answers to evaluate fairly. Please provide complete responses.';
    return capped;
  } catch {
    return generateFallbackEvaluation({ answeredCount: 0, totalCount: 0 });
  }
}

// Store resume data in memory (use database in production)
const sessions = new Map();

// Routes
app.post('/api/upload-resume', upload.single('resume'), async (req, res) => {
  try {
    const { userName, jobRole } = req.body;
    const file = req.file;

    if (!userName || !file) {
      return res.status(400).json({ 
        success: false, 
        error: 'Name and resume file are required' 
      });
    }

    let resumeText = '';

    // Extract text based on file type
    if (file.mimetype === 'application/pdf') {
      resumeText = await extractTextFromPDF(file.path);
    } else if (file.mimetype === 'text/plain') {
      resumeText = extractTextFromTXT(file.path);
    } else {
      // For DOCX files, you would need additional libraries like mammoth
      // This is a simplified version - implement DOCX parsing as needed
      resumeText = "DOCX file content extraction would be implemented here";
    }

    // Clean up uploaded file
    fs.unlinkSync(file.path);

    // Analyze resume with AI
    const questions = await analyzeResumeWithAI(resumeText, userName, jobRole);

    // Create session
    const sessionId = Date.now().toString();
    sessions.set(sessionId, {
      userName,
      resumeText,
      questions,
      answers: [],
      jobRole: jobRole || 'Software Engineer'
    });

    res.json({
      success: true,
      sessionId,
      questions: questions,
      message: 'Resume analyzed successfully'
    });

  } catch (error) {
    console.error('Upload Error:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
});

app.post('/api/text-resume', async (req, res) => {
  try {
    const { userName, resumeText, jobRole } = req.body;

    if (!userName || !resumeText) {
      return res.status(400).json({ 
        success: false, 
        error: 'Name and resume text are required' 
      });
    }

    // Analyze resume with AI
    const questions = await analyzeResumeWithAI(resumeText, userName, jobRole);

    // Create session
    const sessionId = Date.now().toString();
    sessions.set(sessionId, {
      userName,
      resumeText,
      questions,
      answers: [],
      jobRole: jobRole || 'Software Engineer'
    });

    res.json({
      success: true,
      sessionId,
      questions: questions,
      message: 'Resume analyzed successfully'
    });

  } catch (error) {
    console.error('Text Resume Error:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
});

app.post('/api/submit-answer', (req, res) => {
  try {
    const { sessionId, questionIndex, answer } = req.body;

    if (!sessionId || !sessions.has(sessionId)) {
      return res.status(404).json({ 
        success: false, 
        error: 'Session not found' 
      });
    }

    const session = sessions.get(sessionId);
    session.answers[questionIndex] = answer;

    res.json({
      success: true,
      message: 'Answer saved successfully'
    });

  } catch (error) {
    console.error('Submit Answer Error:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
});

app.post('/api/evaluate-interview', async (req, res) => {
  try {
    const { sessionId } = req.body;

    if (!sessionId || !sessions.has(sessionId)) {
      return res.status(404).json({ 
        success: false, 
        error: 'Session not found' 
      });
    }

    const session = sessions.get(sessionId);
    const { questions, answers, resumeText } = session;

    // If no answers at all, return strict low evaluation without calling AI
    const answeredCount = (answers || []).filter(a => typeof a === 'string' && a.trim().length > 0).length;
    let evaluation;
    if (answeredCount === 0) {
      evaluation = generateStrictNoAnswerEvaluation();
    } else {
      // Evaluate answers with AI
      evaluation = await evaluateAnswersWithAI(questions, answers, resumeText);
    }

    // Store evaluation in session
    session.evaluation = evaluation;

    res.json({
      success: true,
      evaluation: evaluation
    });

  } catch (error) {
    console.error('Evaluation Error:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
});

// Transcribe uploaded audio to text (voice fallback)
app.post('/api/transcribe', audioUpload.single('audio'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'Audio file is required' });
    }

    const audioPath = req.file.path;

    // Ensure API key exists
    if (!process.env.OPENAI_API_KEY || process.env.OPENAI_API_KEY === 'your-openai-api-key-here') {
      // Clean up file before returning
      try { fs.unlinkSync(audioPath); } catch {}
      return res.status(500).json({ success: false, error: 'OpenAI API key is not configured on the server' });
    }

    // Transcribe using Whisper
    let transcriptionText = '';
    try {
      const fileStream = fs.createReadStream(audioPath);
      const transcription = await openai.audio.transcriptions.create({
        file: fileStream,
        model: 'whisper-1'
      });
      transcriptionText = (transcription && (transcription.text || transcription.data?.text)) || '';
    } catch (apiError) {
      console.error('Transcription API Error:', apiError);
      // Clean up file and return error
      try { fs.unlinkSync(audioPath); } catch {}
      return res.status(500).json({ success: false, error: 'Failed to transcribe audio' });
    }

    // Clean up uploaded file
    try { fs.unlinkSync(audioPath); } catch {}

    return res.json({ success: true, text: transcriptionText });
  } catch (error) {
    console.error('Transcription Route Error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
});

app.get('/api/session/:sessionId', (req, res) => {
  try {
    const { sessionId } = req.params;
    
    if (!sessions.has(sessionId)) {
      return res.status(404).json({ 
        success: false, 
        error: 'Session not found' 
      });
    }

    const session = sessions.get(sessionId);
    res.json({
      success: true,
      session: {
        userName: session.userName,
        questions: session.questions,
        answers: session.answers,
        jobRole: session.jobRole
      }
    });

  } catch (error) {
    console.error('Get Session Error:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
});

// Serve the frontend
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Error handling middleware
app.use((error, req, res, next) => {
  console.error('Server Error:', error);
  res.status(500).json({ 
    success: false, 
    error: error.message 
  });
});

app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log(`📝 Open http://localhost:${PORT} in your browser`);
  console.log(`🔑 Make sure to set OPENAI_API_KEY in your .env file`);
});