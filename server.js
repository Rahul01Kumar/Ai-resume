const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const multer = require('multer');
const pdfModule = require('pdf-parse');
const pdf = (pdfModule && (pdfModule.default || pdfModule.pdf)) || pdfModule;
const fs = require('fs');
const path = require('path');
const { OpenAI } = require('openai');
require('dotenv').config({ override: true });

const app = express();
const PORT = process.env.PORT || 3000;

// Normalize and trim API key to avoid accidental whitespace issues
let OPENAI_API_KEY = (process.env.OPENAI_API_KEY || '').trim();

// If dotenv didn't populate the key (or it's empty), try to read .env directly as a fallback
if (!OPENAI_API_KEY) {
  try {
    const envPath = path.join(__dirname, '.env');
    if (fs.existsSync(envPath)) {
      const raw = fs.readFileSync(envPath, 'utf8');
      // Improved regex to handle 'export', spaces, and different environments
      const match = raw.match(/^\s*(?:export\s+)?OPENAI_API_KEY\s*=\s*['"]?(.*?)['"]?\s*$/m);
      if (match && match[1]) {
        OPENAI_API_KEY = match[1].trim();
        // Also ensure process.env is populated for other code
        process.env.OPENAI_API_KEY = OPENAI_API_KEY;
      }
    }
  } catch (e) {
    // ignore file read errors
  }
}

// Helper to check if the key is a placeholder
const isPlaceholderKey = (key) => {
  const placeholders = [
    'your-openai-api-key-here',
    'your_key_here',
    'your-key-here',
    'PASTE_YOUR_KEY_HERE',
    'sk-...'
  ];
  return !key || placeholders.includes(key) || key.length < 20;
};

// Initialize OpenAI
const openai = new OpenAI({
  apiKey: isPlaceholderKey(OPENAI_API_KEY) ? 'no-key-provided' : OPENAI_API_KEY
});

// Validate OpenAI API key early
if (isPlaceholderKey(OPENAI_API_KEY)) {
  console.warn('\n⚠️  OPENAI_API_KEY IS MISSING OR USING A PLACEHOLDER!');
  console.warn('⚠️  Please update your .env file with a valid OpenAI API key.');
  console.warn('⚠️  The app will run in "OFFLINE MODE" with limited features.\n');
}

// Debug: show key detection (safe)
console.log('API Key Status:', isPlaceholderKey(OPENAI_API_KEY) ? 'Placeholder/Missing' : 'Configured');

// Debug: show whether API key was loaded (do not print the key itself)
console.log('OPENAI_API_KEY present:', !!OPENAI_API_KEY, 'length:', OPENAI_API_KEY ? OPENAI_API_KEY.length : 0);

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
    // Check for placeholder key before calling AI
    if (isPlaceholderKey(OPENAI_API_KEY)) {
      console.log('Using local fallback for resume analysis (No API key)');
      return generateFallbackQuestions(resumeText, userName, jobRole);
    }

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
    const skills = [
      'javascript', 'python', 'java', 'react', 'node', 'aws', 'docker', 'sql', 'mongodb',
      'typescript', 'angular', 'vue', 'spring', 'django', 'flask', 'kubernetes', 'git',
      'html', 'css', 'agile', 'scrum', 'testing', 'devops', 'machine learning'
    ];
    skills.forEach(skill => {
      if (lower.includes(skill)) hints.push(skill.charAt(0).toUpperCase() + skill.slice(1));
    });
  } catch { }

  const techPool = hints.length > 0 ? hints : ['the technologies you list'];
  const getTech = () => techPool[Math.floor(Math.random() * techPool.length)];

  const questionPool = [
    `Can you summarize your most relevant experience for ${role}, ${name}?`,
    `Which projects best demonstrate your expertise in ${getTech()}? What was your role?`,
    `Describe a technically challenging problem you solved with ${getTech()} and your approach.`,
    `How do you ensure code quality (testing, reviews, CI/CD) when working with ${getTech()}?`,
    `Tell me about a time you optimized performance. What metrics improved?`,
    `How do you design scalable systems? Walk through a recent architecture decision.`,
    `Share a mistake you made in a project and what you learned from it.`,
    `How do you collaborate across teams and handle conflicting priorities?`,
    `What trade-offs did you consider in your most recent implementation using ${getTech()}?`,
    `What skills are you currently developing to grow toward ${role}?`,
    `How do you keep your technical skills in ${getTech()} up to date?`,
    `Tell me about your experience with ${getTech()} in a production environment.`,
    `How do you handle debugging complex production issues?`,
    `Describe your ideal development workflow.`
  ];

  // Shuffle and pick 10
  return questionPool.sort(() => 0.5 - Math.random()).slice(0, 10);
}

// AI-powered answer evaluation
async function evaluateAnswersWithAI(questions, answers, resumeText) {
  try {
    const answeredCount = (answers || []).filter(a => typeof a === 'string' && a.trim().length > 0).length;
    const totalCount = (questions || []).length || 0;

    // Check for placeholder key before calling AI
    if (isPlaceholderKey(OPENAI_API_KEY)) {
      console.log('Using local fallback for evaluation (No API key)');
      if (answeredCount === 0) return generateStrictNoAnswerEvaluation();
      return generateFallbackEvaluation({ answeredCount, totalCount });
    }

    // Hard guard: if no answers provided, return a strict low evaluation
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

    // Ensure API key exists and is not a placeholder
    if (isPlaceholderKey(OPENAI_API_KEY)) {
      // Clean up file before returning
      try { fs.unlinkSync(audioPath); } catch { }
      return res.status(200).json({
        success: false,
        error: 'OpenAI API key is not configured. Voice transcription requires a valid key. Please type your answer instead.',
        isPlaceholder: true
      });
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
      try { fs.unlinkSync(audioPath); } catch { }

      let errorMsg = 'Failed to transcribe audio';
      if (apiError.status === 401) errorMsg = 'Invalid API Key. Please check your .env file.';
      if (apiError.status === 429) errorMsg = 'OpenAI Quota exceeded. Using typing mode instead.';

      return res.status(500).json({
        success: false,
        error: errorMsg,
        details: apiError.message
      });
    }

    // Clean up uploaded file
    try { fs.unlinkSync(audioPath); } catch { }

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

// Help user verify API key status
app.get('/api/debug-key', (req, res) => {
  const key = OPENAI_API_KEY || '';
  res.json({
    present: key.length > 0,
    length: key.length,
    prefix: key.substring(0, 3) + '...',
    suffix: '...' + key.substring(key.length - 3),
    isPlaceholder: isPlaceholderKey(key),
    envPath: path.join(__dirname, '.env'),
    fileExists: fs.existsSync(path.join(__dirname, '.env'))
  });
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