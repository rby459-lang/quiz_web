
import React, { useState, useEffect, useRef } from 'react';
import { Layout } from './components/Layout';
import { 
  Upload, 
  Loader2, 
  ArrowRight, 
  User, 
  Bot, 
  Mic, 
  MicOff, 
  Volume2, 
  VolumeX,
  Sparkles,
  FileText,
  Briefcase,
  CheckCircle2,
  FileDown,
  X,
  Edit3,
  Send,
  Check
} from 'lucide-react';
import { Message, Role } from './types';
import { 
  generateInterviewResponse, 
  generateSpeech, 
  extractTextFromAsset,
  generateReportContent
} from './services/geminiService';
import { 
  decode, 
  decodeAudioData, 
  cleanTextForSpeech 
} from './utils/audio-helpers';
import { jsPDF } from 'jspdf';

const TOTAL_QUESTIONS = 25;

const App: React.FC = () => {
  const [step, setStep] = useState<'setup' | 'interview'>('setup');
  const [resume, setResume] = useState('');
  const [jd, setJd] = useState('');
  const [isExtracting, setIsExtracting] = useState(false);
  
  const [chat, setChat] = useState<Message[]>([]);
  const [userInput, setUserInput] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [isVoiceEnabled, setIsVoiceEnabled] = useState(true);
  const [isListening, setIsListening] = useState(false);
  const [questionCount, setQuestionCount] = useState(0);
  const [isGeneratingPDF, setIsGeneratingPDF] = useState(false);
  const [isReviewing, setIsReviewing] = useState(false);

  const audioContextRef = useRef<AudioContext | null>(null);
  const recognitionRef = useRef<any>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const nextStartTimeRef = useRef(0);

  // Resume audio context on any user interaction to comply with browser policies
  const ensureAudioContext = async () => {
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
    }
    if (audioContextRef.current.state === 'suspended') {
      await audioContextRef.current.resume();
    }
    return audioContextRef.current;
  };

  useEffect(() => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (SpeechRecognition && !recognitionRef.current) {
      const recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = 'en-US';

      recognition.onresult = (event: any) => {
        let currentTranscript = '';
        for (let i = event.resultIndex; i < event.results.length; ++i) {
          currentTranscript += event.results[i][0].transcript;
        }
        if (currentTranscript) {
          setUserInput(prev => {
            // Check if we already have this text to avoid duplication in some browsers
            if (prev.endsWith(currentTranscript.trim())) return prev;
            return (prev + ' ' + currentTranscript).trim();
          });
        }
      };

      recognition.onend = () => {
        // We set isListening false here if it wasn't manually stopped
        setIsListening(false);
      };

      recognition.onerror = (event: any) => {
        console.error("Speech Recognition Error:", event.error);
        setIsListening(false);
      };

      recognitionRef.current = recognition;
    }
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat, isTyping]);

  const speak = async (text: string) => {
    if (!isVoiceEnabled || !text) return;
    const ctx = await ensureAudioContext();

    try {
      const base64Audio = await generateSpeech(cleanTextForSpeech(text));
      if (base64Audio) {
        const decodedBytes = decode(base64Audio);
        const audioBuffer = await decodeAudioData(decodedBytes, ctx, 24000, 1);
        
        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(ctx.destination);
        
        // Queue audio to play sequentially
        nextStartTimeRef.current = Math.max(nextStartTimeRef.current, ctx.currentTime);
        source.start(nextStartTimeRef.current);
        nextStartTimeRef.current += audioBuffer.duration;
      }
    } catch (err) {
      console.error("Audio playback error:", err);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>, type: 'resume' | 'jd') => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsExtracting(true);
    try {
      const reader = new FileReader();
      const content = await new Promise<string>((resolve) => {
        reader.onload = async (ev) => {
          const res = ev.target?.result;
          if (typeof res === 'string') {
            if (file.type === 'application/pdf' || file.type.startsWith('image/')) {
              const base64 = res.split(',')[1];
              const extracted = await extractTextFromAsset(base64, file.type);
              resolve(extracted);
            } else {
              resolve(res);
            }
          }
        };
        if (file.type === 'application/pdf' || file.type.startsWith('image/')) {
          reader.readAsDataURL(file);
        } else {
          reader.readAsText(file);
        }
      });

      if (type === 'resume') setResume(content);
      else setJd(content);
    } catch (err) {
      console.error("File processing error:", err);
    } finally {
      setIsExtracting(false);
    }
  };

  const getSystemPrompt = (currentCount: number) => {
    let phase = "";
    if (currentCount <= 15) {
      phase = "Phase 1: Technical and Subject-based. Elite technical depth required.";
    } else if (currentCount <= 20) {
      phase = "Phase 2: Behavioral / Leadership. Assessment of soft skills and cultural fit.";
    } else {
      phase = "Phase 3: Career Strategy & Logistics. Assessment of motivation and negotiation skills.";
    }

    return `
      Your name is Krishna. You are a world-class Senior Executive Interviewer.
      Tone: Strictly professional, direct, elite.
      ABSOLUTELY FORBIDDEN: Do not say "Namaste". 
      
      Session: Question ${currentCount} of ${TOTAL_QUESTIONS}.
      Context Phase: ${phase}
      Resume Summary: ${resume.substring(0, 1000)}
      Job Description: ${jd.substring(0, 1000)}
      
      BEHAVIOR:
      1. Provide high-level professional feedback on the previous answer.
      2. Ask ONE focused question for the current phase.
      3. If Q${TOTAL_QUESTIONS}, conclude formally.
      4. Max 100 words per response.
    `;
  };

  const startInterview = async () => {
    if (!resume || !jd) return;
    await ensureAudioContext();
    setStep('interview');
    setIsTyping(true);
    setQuestionCount(1);

    const initialSystemPrompt = getSystemPrompt(1);
    try {
      const initialMsg: Message = { role: 'user', content: "The candidate is ready to start the professional session." };
      const responseText = await generateInterviewResponse([initialMsg], initialSystemPrompt);
      setChat([{ role: 'assistant', content: responseText }]);
      speak(responseText);
    } catch (err) {
      console.error(err);
    } finally {
      setIsTyping(false);
    }
  };

  const submitFinalAnswer = async () => {
    if (!userInput.trim() || isTyping) return;
    await ensureAudioContext();
    setIsReviewing(false);

    const userMsg: Message = { role: 'user', content: userInput };
    const currentChat = [...chat, userMsg];
    
    setChat(currentChat);
    setUserInput('');
    setIsTyping(true);
    
    const nextCount = questionCount + 1;
    setQuestionCount(nextCount);

    try {
      const prompt = getSystemPrompt(nextCount);
      const responseText = await generateInterviewResponse(currentChat, prompt);
      
      const assistantMsg: Message = { role: 'assistant', content: responseText };
      setChat(prev => [...prev, assistantMsg]);
      speak(responseText);
    } catch (err) {
      const errorMsg = "I apologize, a technical interruption occurred. Please repeat your last response.";
      setChat(prev => [...prev, { role: 'assistant', content: errorMsg }]);
      speak(errorMsg);
    } finally {
      setIsTyping(false);
    }
  };

  const toggleMic = async () => {
    if (!recognitionRef.current) return;
    await ensureAudioContext();

    if (isListening) {
      recognitionRef.current.stop();
      setIsListening(false);
      // Automatically show review screen after stopping the mic if there's content
      if (userInput.trim()) {
        setIsReviewing(true);
      }
    } else {
      recognitionRef.current.start();
      setIsListening(true);
    }
  };

  const handleReviewClick = async () => {
    await ensureAudioContext();
    if (isListening) {
      toggleMic();
    } else if (userInput.trim()) {
      setIsReviewing(true);
    }
  };

  const generatePDFReport = async () => {
    if (chat.length === 0) return;
    setIsGeneratingPDF(true);

    try {
      const reportContent = await generateReportContent(chat, resume, jd);
      const doc = new jsPDF();
      doc.setFontSize(24);
      doc.setTextColor(79, 70, 229);
      doc.text("EXECUTIVE INTERVIEW ANALYSIS", 10, 25);
      doc.setFontSize(10);
      doc.setTextColor(150);
      doc.text(`Krishna AI Coach | Session Date: ${new Date().toLocaleString()}`, 10, 32);
      doc.line(10, 35, 200, 35);

      let yPos = 45;
      const pageWidth = 190;
      doc.setFontSize(16);
      doc.setTextColor(30);
      doc.text("Ideal Subject-Matter Responses", 10, yPos);
      yPos += 10;
      doc.setFontSize(11);
      doc.setTextColor(60);
      
      const lines = doc.splitTextToSize(reportContent, pageWidth);
      lines.forEach((line: string) => {
        if (yPos > 280) { doc.addPage(); yPos = 20; }
        doc.text(line, 10, yPos); yPos += 6;
      });

      doc.save(`Krishna_Interview_Master_Report.pdf`);
    } catch (err) {
      console.error("PDF failure:", err);
    } finally {
      setIsGeneratingPDF(false);
    }
  };

  const progressPercentage = Math.min((questionCount / TOTAL_QUESTIONS) * 100, 100);

  return (
    <Layout showExport={step === 'interview' && questionCount >= TOTAL_QUESTIONS} onExport={generatePDFReport}>
      {/* Enhanced Full-Screen Review Screen */}
      {isReviewing && (
        <div className="fixed inset-0 z-[100] bg-slate-900/95 backdrop-blur-2xl animate-in fade-in zoom-in-95 duration-300 flex items-center justify-center p-4 md:p-8">
          <div className="bg-white w-full max-w-5xl rounded-[3rem] shadow-[0_35px_60px_-15px_rgba(0,0,0,0.3)] overflow-hidden flex flex-col max-h-[92vh] border border-white/20">
            <div className="p-8 md:p-10 border-b border-slate-100 flex justify-between items-center bg-slate-50/50">
              <div className="flex items-center gap-5">
                <div className="w-14 h-14 bg-indigo-600 rounded-2xl flex items-center justify-center text-white shadow-xl shadow-indigo-200">
                  <Edit3 size={28} />
                </div>
                <div>
                  <h3 className="text-2xl font-black text-slate-900 leading-tight">Review Your Statement</h3>
                  <div className="flex items-center gap-2 mt-1">
                    <span className="px-2 py-0.5 bg-indigo-100 text-indigo-700 text-[10px] font-black uppercase rounded-md tracking-widest">Question {questionCount}</span>
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Executive Assessment</span>
                  </div>
                </div>
              </div>
              <button onClick={() => setIsReviewing(false)} className="p-4 hover:bg-slate-200 rounded-2xl transition-all group">
                <X size={28} className="text-slate-400 group-hover:text-slate-600" />
              </button>
            </div>
            
            <div className="flex-1 p-8 md:p-12 overflow-y-auto bg-white">
              <div className="mb-6 flex justify-between items-end">
                <label className="text-[10px] font-black text-indigo-600 uppercase tracking-[0.2em]">Live Transcript Preview</label>
                <span className="text-[10px] font-bold text-slate-300 uppercase tracking-widest">{userInput.length} Characters Captured</span>
              </div>
              <textarea 
                className="w-full h-72 p-10 bg-slate-50 rounded-[2.5rem] text-xl md:text-2xl font-medium text-slate-800 border-2 border-transparent focus:border-indigo-100 outline-none resize-none transition-all leading-relaxed placeholder:italic placeholder:text-slate-300"
                value={userInput}
                onChange={(e) => setUserInput(e.target.value)}
                placeholder="Transcribing your professional experience..."
                autoFocus
              />
              <div className="mt-8 grid md:grid-cols-2 gap-4">
                <div className="p-6 bg-green-50 rounded-3xl border border-green-100 flex items-start gap-4">
                  <Check className="text-green-600 shrink-0 mt-1" size={20} />
                  <div>
                    <h4 className="text-sm font-black text-green-900 uppercase tracking-wide mb-1">Clarity Check</h4>
                    <p className="text-xs text-green-700 leading-relaxed font-medium">Your answer is being recorded accurately. Feel free to add more technical details now.</p>
                  </div>
                </div>
                <div className="p-6 bg-indigo-50 rounded-3xl border border-indigo-100 flex items-start gap-4">
                  <Sparkles className="text-indigo-600 shrink-0 mt-1" size={20} />
                  <div>
                    <h4 className="text-sm font-black text-indigo-900 uppercase tracking-wide mb-1">AI Recommendation</h4>
                    <p className="text-xs text-indigo-700 leading-relaxed font-medium">Krishna will analyze this text for STAR-method alignment. Ensure your impact is measurable.</p>
                  </div>
                </div>
              </div>
            </div>
            
            <div className="p-8 md:p-10 bg-slate-50 border-t border-slate-100 flex flex-col md:flex-row gap-4">
              <button 
                onClick={() => setIsReviewing(false)} 
                className="flex-1 py-6 bg-white border border-slate-200 text-slate-600 rounded-3xl font-bold shadow-sm hover:bg-slate-100 transition-all active:scale-95 text-lg"
              >
                RETURN TO SESSION
              </button>
              <button 
                onClick={submitFinalAnswer}
                className="flex-[2] py-6 bg-slate-900 text-white rounded-3xl font-bold shadow-2xl shadow-slate-200 flex items-center justify-center gap-4 hover:bg-slate-800 transition-all active:scale-95 text-lg group"
              >
                SUBMIT TO KRISHNA COACH
                <div className="w-8 h-8 bg-indigo-600 rounded-xl flex items-center justify-center group-hover:rotate-12 transition-transform">
                  <Send size={18} />
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {step === 'setup' ? (
        <div className="animate-in fade-in duration-700 max-w-4xl mx-auto space-y-10 py-6">
          <div className="text-center space-y-6">
            <div className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-50 text-indigo-700 rounded-full text-[10px] font-black uppercase tracking-widest border border-indigo-100">
              <Sparkles size={12} />
              Professional Mock Simulator
            </div>
            <h2 className="text-6xl font-black tracking-tighter text-slate-900 md:text-7xl">
              Elevate your <span className="text-indigo-600">Career.</span>
            </h2>
            <p className="text-slate-500 text-xl max-w-2xl mx-auto font-medium">
              Join the elite. Krishna conducts a deep-dive professional assessment to refine your interview precision.
            </p>
          </div>

          <div className="grid md:grid-cols-2 gap-8">
            <div className="bg-white p-8 rounded-[3rem] border border-slate-200 shadow-sm transition-all hover:shadow-2xl hover:shadow-indigo-50 hover:-translate-y-1">
              <div className="flex items-center gap-4 mb-8">
                <div className="p-4 bg-indigo-50 text-indigo-600 rounded-[1.5rem]"><FileText size={28} /></div>
                <h3 className="font-bold text-xl text-slate-900">Experience Profile</h3>
              </div>
              <div className="relative h-32 border-2 border-dashed rounded-[2rem] flex flex-col items-center justify-center bg-slate-50 border-slate-200 hover:border-indigo-400 hover:bg-indigo-50/30 transition-all cursor-pointer mb-6 overflow-hidden">
                <input type="file" className="absolute inset-0 opacity-0 cursor-pointer" onChange={e => handleFileUpload(e, 'resume')} />
                <Upload className="w-8 h-8 text-slate-400 mb-2" />
                <span className="text-xs font-bold text-slate-500 uppercase tracking-widest">Upload Profile (PDF/IMAGE)</span>
              </div>
              <textarea 
                className="w-full h-44 p-6 bg-slate-50 rounded-[2rem] text-sm border-none outline-none resize-none transition-all placeholder:text-slate-400 font-medium" 
                placeholder="Paste professional overview..." 
                value={resume} 
                onChange={e => setResume(e.target.value)} 
              />
            </div>

            <div className="bg-white p-8 rounded-[3rem] border border-slate-200 shadow-sm transition-all hover:shadow-2xl hover:shadow-violet-50 hover:-translate-y-1">
              <div className="flex items-center gap-4 mb-8">
                <div className="p-4 bg-violet-50 text-violet-600 rounded-[1.5rem]"><Briefcase size={28} /></div>
                <h3 className="font-bold text-xl text-slate-900">Target Role</h3>
              </div>
              <div className="relative h-32 border-2 border-dashed rounded-[2rem] flex flex-col items-center justify-center bg-slate-50 border-slate-200 hover:border-violet-400 hover:bg-violet-50/30 transition-all cursor-pointer mb-6">
                <input type="file" className="absolute inset-0 opacity-0 cursor-pointer" onChange={e => handleFileUpload(e, 'jd')} />
                <Upload className="w-8 h-8 text-slate-400 mb-2" />
                <span className="text-xs font-bold text-slate-500 uppercase tracking-widest">Upload Job Description</span>
              </div>
              <textarea 
                className="w-full h-44 p-6 bg-slate-50 rounded-[2rem] text-sm border-none outline-none resize-none transition-all placeholder:text-slate-400 font-medium" 
                placeholder="Paste JD text..." 
                value={jd} 
                onChange={e => setJd(e.target.value)} 
              />
            </div>
          </div>

          <div className="flex flex-col items-center gap-6">
            <button 
              onClick={startInterview} 
              disabled={!resume || !jd || isExtracting} 
              className="w-full max-w-lg py-8 bg-slate-900 text-white rounded-[2.5rem] font-bold shadow-2xl transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-4 text-xl group"
            >
              {isExtracting ? (
                <Loader2 className="animate-spin" />
              ) : (
                <>
                  INITIALIZE SESSION
                  <div className="w-10 h-10 bg-indigo-600 rounded-2xl flex items-center justify-center group-hover:scale-110 transition-transform">
                    <Sparkles size={20} />
                  </div>
                </>
              )}
            </button>
            <span className="text-[10px] font-black text-slate-400 uppercase tracking-[0.3em]">Calibrated for Executive Recruitment Standards</span>
          </div>
        </div>
      ) : (
        <div className="animate-in slide-in-from-bottom-12 duration-600 max-w-4xl mx-auto flex flex-col h-[calc(100vh-160px)]">
          {/* Professional Progress Dashboard */}
          <div className="mb-6 bg-white p-5 rounded-[2rem] shadow-sm border border-slate-100 flex items-center justify-between gap-6">
            <div className="flex-1 flex flex-col gap-2">
               <div className="flex justify-between items-end mb-1">
                 <span className="text-[10px] font-black text-indigo-600 uppercase tracking-widest">Interview Progress</span>
                 <span className="text-[10px] font-bold text-slate-400">{Math.round(progressPercentage)}% Complete</span>
               </div>
               <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                 <div className="h-full bg-indigo-600 transition-all duration-1000 ease-out" style={{ width: `${progressPercentage}%` }} />
               </div>
            </div>
            <div className="flex flex-col items-center bg-indigo-50 px-4 py-2 rounded-2xl border border-indigo-100">
              <span className="text-[8px] font-black text-indigo-400 uppercase tracking-widest">Current</span>
              <span className="text-lg font-black text-indigo-600 leading-none">Q{questionCount}</span>
            </div>
          </div>

          <div className="flex-1 bg-white rounded-[3.5rem] shadow-2xl shadow-indigo-100/30 border border-slate-100 flex flex-col overflow-hidden relative">
            {/* Completion Terminal Overlay */}
            {questionCount >= TOTAL_QUESTIONS && chat.length > 0 && chat[chat.length-1].role === 'assistant' && (
              <div className="absolute inset-0 z-40 bg-white/98 backdrop-blur-md flex flex-col items-center justify-center p-12 text-center animate-in fade-in duration-700">
                <div className="w-24 h-24 bg-green-50 text-green-600 rounded-[2rem] flex items-center justify-center mb-8 shadow-xl shadow-green-100 border border-green-100">
                  <CheckCircle2 size={48} />
                </div>
                <h3 className="text-4xl font-black text-slate-900 mb-4 tracking-tight">Executive Simulation Complete</h3>
                <p className="text-slate-500 max-w-md mb-12 text-lg font-medium leading-relaxed">Krishna has synthesized your performance data. Your strategic master-report is ready for final delivery.</p>
                <button 
                  onClick={generatePDFReport} 
                  disabled={isGeneratingPDF} 
                  className="flex items-center gap-4 px-12 py-7 bg-slate-900 text-white rounded-[2.5rem] font-bold shadow-2xl hover:bg-slate-800 transition-all hover:scale-105 active:scale-95"
                >
                  {isGeneratingPDF ? (
                    <Loader2 className="animate-spin" />
                  ) : (
                    <>
                      <FileDown size={24} />
                      DELIVER PERFORMANCE REPORT
                    </>
                  )}
                </button>
              </div>
            )}

            {/* Elite Chat Interface */}
            <div className="flex-1 overflow-y-auto p-8 md:p-12 space-y-10 custom-scrollbar bg-slate-50/30">
              {chat.map((msg, idx) => (
                <div key={idx} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} animate-in slide-in-from-bottom-4 duration-500`}>
                  <div className={`flex gap-5 max-w-[88%] ${msg.role === 'user' ? 'flex-row-reverse' : 'flex-row'}`}>
                    <div className={`w-12 h-12 rounded-[1.25rem] flex items-center justify-center flex-shrink-0 shadow-lg ${msg.role === 'user' ? 'bg-indigo-50 text-indigo-600 border border-indigo-100' : 'bg-slate-900 text-white'}`}>
                      {msg.role === 'user' ? <User size={24} /> : <Bot size={24} />}
                    </div>
                    <div className={`p-7 rounded-[2rem] text-[15px] leading-[1.6] shadow-sm ${msg.role === 'user' ? 'bg-indigo-600 text-white rounded-tr-none' : 'bg-white border border-slate-100 text-slate-800 rounded-tl-none'}`}>
                      {msg.content}
                    </div>
                  </div>
                </div>
              ))}
              {isTyping && (
                <div className="flex items-center gap-5">
                  <div className="w-12 h-12 rounded-[1.25rem] bg-slate-900 text-white flex items-center justify-center animate-pulse"><Bot size={24} /></div>
                  <div className="flex gap-2 p-5 bg-white border border-slate-100 rounded-[1.5rem] shadow-sm">
                    <div className="w-2.5 h-2.5 bg-indigo-600 rounded-full animate-bounce [animation-delay:-0.3s]"></div>
                    <div className="w-2.5 h-2.5 bg-indigo-600 rounded-full animate-bounce [animation-delay:-0.15s]"></div>
                    <div className="w-2.5 h-2.5 bg-indigo-600 rounded-full animate-bounce"></div>
                  </div>
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            {/* Integrated Input Dashboard */}
            <div className="p-8 md:p-10 bg-white border-t border-slate-100 space-y-6 shadow-[0_-10px_30px_-15px_rgba(0,0,0,0.05)]">
              <div className="flex items-center gap-5">
                <button 
                  onClick={toggleMic}
                  disabled={questionCount >= TOTAL_QUESTIONS}
                  className={`w-20 h-20 rounded-[2rem] flex items-center justify-center transition-all shadow-2xl active:scale-90 ${isListening ? 'bg-red-500 text-white animate-pulse ring-8 ring-red-50' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'} disabled:opacity-20`}
                >
                  {isListening ? <MicOff size={32} /> : <Mic size={32} />}
                </button>

                <div className="flex-1 flex gap-4 relative group">
                  <input 
                    disabled={questionCount >= TOTAL_QUESTIONS || isListening}
                    className="w-full p-6 pr-20 rounded-[2.5rem] bg-slate-50 border-none outline-none text-base font-semibold focus:ring-4 ring-indigo-50 transition-all disabled:opacity-60 placeholder:text-slate-400"
                    placeholder={isListening ? "Krishna is listening... Click mic again to stop and review." : "Type your answer or use the microphone..."}
                    value={userInput}
                    onChange={e => setUserInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleReviewClick(); }}
                  />
                  <button 
                    onClick={handleReviewClick}
                    disabled={!userInput.trim() || isTyping || questionCount >= TOTAL_QUESTIONS}
                    className="absolute right-3 top-3 w-14 h-14 bg-slate-900 text-white rounded-3xl flex items-center justify-center shadow-xl active:scale-95 disabled:opacity-20 group-hover:bg-slate-800 transition-all"
                  >
                    <ArrowRight size={24} />
                  </button>
                </div>
              </div>

              <div className="flex justify-between items-center px-4">
                <div className="flex items-center gap-4">
                   <div className={`w-3 h-3 rounded-full ${isListening ? 'bg-red-500 animate-ping' : 'bg-slate-200'}`}></div>
                   <span className="text-[10px] font-black uppercase tracking-[0.25em] text-slate-400">
                     {isListening ? 'Acoustic Capture Active' : 'Microphone Ready'}
                   </span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[10px] font-black text-slate-300 uppercase tracking-widest mr-2">Audio Systems</span>
                  <button 
                    onClick={() => setIsVoiceEnabled(!isVoiceEnabled)} 
                    className={`flex items-center gap-2 px-5 py-2.5 rounded-2xl text-[10px] font-black uppercase tracking-widest transition-all ${isVoiceEnabled ? 'bg-indigo-50 text-indigo-600 shadow-sm border border-indigo-100' : 'bg-slate-50 text-slate-400'}`}
                  >
                    {isVoiceEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
                    {isVoiceEnabled ? 'Speaker Active' : 'System Muted'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </Layout>
  );
};

export default App;
