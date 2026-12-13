import React, { useState, useEffect, useRef } from 'react';
import { Sidebar, cleanTitle } from './components/Sidebar';
import { Header } from './components/Header';
import { ChatView } from './components/ChatView';
import { ArenaView } from './components/ArenaView';
import { ChatMessage, Attachment, ChatSession } from './types';
import { useAuth } from './context/AuthContext';
import { db } from './firebase';
import { doc, setDoc, deleteDoc, getDocs, collection, query, orderBy, limit } from 'firebase/firestore';
import { queryCloudMemories, saveCloudMemory, preloadCloudMemories } from './services/firestoreMemory';

const INITIAL_SESSION_ID = 'session_default';

const getDeletedSessionIds = (): Set<string> => {
  try {
    const saved = localStorage.getItem('omniz_deleted_sessions');
    if (saved) {
      const arr = JSON.parse(saved);
      if (Array.isArray(arr)) return new Set(arr);
    }
  } catch {}
  return new Set();
};

const addDeletedSessionId = (id: string) => {
  try {
    const set = getDeletedSessionIds();
    set.add(id);
    localStorage.setItem('omniz_deleted_sessions', JSON.stringify(Array.from(set).slice(-150)));
  } catch {}
};

export default function App() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [selectedModel, setSelectedModel] = useState<string>('omni-z-flash');
  const [deepThinkingEnabled, setDeepThinkingEnabled] = useState<boolean>(false);
  const enableSearch = true;
  const [isLoading, setIsLoading] = useState(false);
  const [currentView, setCurrentView] = useState<'chat' | 'arena'>('chat');
  const { user } = useAuth();
  const abortControllerRef = useRef<AbortController | null>(null);

  const handleStopGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsLoading(false);
  };

  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    try {
      const deletedIds = getDeletedSessionIds();
      const saved = localStorage.getItem('omniz_sessions');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const filtered = parsed
            .filter((s: ChatSession) => !deletedIds.has(s.id))
            .map((s: ChatSession) => ({
              ...s,
              title: cleanTitle(s.title || ''),
            }));
          if (filtered.length > 0) return filtered;
        }
      }
    } catch (e) {
      console.warn('Failed to load sessions from storage:', e);
    }
    return [
      {
        id: INITIAL_SESSION_ID,
        title: 'New conversation',
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ];
  });

  const [activeSessionId, setActiveSessionId] = useState<string>(() => {
    try {
      const savedId = localStorage.getItem('omniz_active_session');
      if (savedId) return savedId;
    } catch (e) {}
    return INITIAL_SESSION_ID;
  });

  const [isTemporaryChat, setIsTemporaryChat] = useState<boolean>(false);
  const [temporarySession, setTemporarySession] = useState<ChatSession>({
    id: 'temporary_chat_session',
    title: 'Temporary chat',
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });

  const handleToggleTemporaryChat = () => {
    setIsTemporaryChat((prev) => {
      const nextState = !prev;
      setTemporarySession({
        id: `temp_${Date.now()}`,
        title: 'Temporary chat',
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      return nextState;
    });
  };

  const handleTurnOffTemporaryChat = () => {
    setTemporarySession({
      id: `temp_${Date.now()}`,
      title: 'Temporary chat',
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    setIsTemporaryChat(false);
  };

  const saveSessionsTimerRef = useRef<any>(null);

  useEffect(() => {
    if (isLoading) return;
    if (saveSessionsTimerRef.current) {
      clearTimeout(saveSessionsTimerRef.current);
    }
    saveSessionsTimerRef.current = setTimeout(() => {
      try {
        localStorage.setItem('omniz_sessions', JSON.stringify(sessions));
      } catch (e) {
        console.warn('Failed to save sessions to storage:', e);
      }
    }, 800);
    return () => {
      if (saveSessionsTimerRef.current) clearTimeout(saveSessionsTimerRef.current);
    };
  }, [sessions, isLoading]);

  useEffect(() => {
    try {
      localStorage.setItem('omniz_active_session', activeSessionId);
    } catch (e) {}
  }, [activeSessionId]);

  useEffect(() => {
    if (!user || user.isGuest) return;
    preloadCloudMemories(user.uid);

    let isMounted = true;
    const loadFromFirestore = async () => {
      try {
        const querySnapshot = await getDocs(
          query(
            collection(db, 'users', user.uid, 'sessions'),
            orderBy('updatedAt', 'desc'),
            limit(30)
          )
        );
        if (!isMounted || querySnapshot.empty) return;

        const deletedIds = getDeletedSessionIds();
        const loadedSessions: ChatSession[] = [];
        querySnapshot.forEach((docSnap) => {
          const data = docSnap.data();
          const docId = data.id || docSnap.id;

          if (deletedIds.has(docId)) {
            deleteDoc(doc(db, 'users', user.uid, 'sessions', docId)).catch(() => {});
            return;
          }

          let parsedMessages: ChatMessage[] = [];
          if (data.messages) {
            try {
              parsedMessages = typeof data.messages === 'string' ? JSON.parse(data.messages) : data.messages;
            } catch {}
          }
          loadedSessions.push({
            id: docId,
            title: cleanTitle(data.title || 'Conversation'),
            messages: parsedMessages,
            createdAt: data.createdAt || Date.now(),
            updatedAt: data.updatedAt || Date.now(),
            isPinned: Boolean(data.isPinned),
            pinnedAt: data.pinnedAt || undefined,
          });
        });

        if (loadedSessions.length > 0 && isMounted) {
          setSessions((prev) => {
            const currentDeleted = getDeletedSessionIds();
            const merged = [...loadedSessions.filter((s) => !currentDeleted.has(s.id))];
            for (const local of prev) {
              if (
                !currentDeleted.has(local.id) &&
                !merged.some((m) => m.id === local.id) &&
                local.messages.length > 0
              ) {
                merged.push(local);
              }
            }
            return merged.length > 0
              ? merged
              : [
                  {
                    id: INITIAL_SESSION_ID,
                    title: 'New conversation',
                    messages: [],
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                  },
                ];
          });
        }
      } catch (err) {
        console.warn('Firestore initial session load note:', err);
      }
    };

    loadFromFirestore();
    return () => {
      isMounted = false;
    };
  }, [user]);

  useEffect(() => {
    if (!user || user.isGuest || isLoading) return;

    const timer = setTimeout(async () => {
      try {
        const deletedIds = getDeletedSessionIds();
        const activeChat = sessions.find(
          (s) => s.id === activeSessionId && !deletedIds.has(s.id) && s.messages && s.messages.length > 0
        );
        if (!activeChat) return;

        await setDoc(
          doc(db, 'users', user.uid, 'sessions', activeChat.id),
          {
            id: activeChat.id,
            userId: user.uid,
            title: activeChat.title,
            messages: JSON.stringify(activeChat.messages.slice(-30)),
            updatedAt: activeChat.updatedAt,
            createdAt: activeChat.createdAt,
            isPinned: Boolean(activeChat.isPinned),
            pinnedAt: activeChat.pinnedAt || null,
          },
          { merge: true }
        );
      } catch (err) {
        console.warn('Firestore session sync note:', err);
      }
    }, 1200);

    return () => clearTimeout(timer);
  }, [sessions, activeSessionId, user, isLoading]);

  const currentSession = isTemporaryChat
    ? temporarySession
    : sessions.find((s) => s.id === activeSessionId) || sessions[0] || {
        id: INITIAL_SESSION_ID,
        title: 'New conversation',
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

  useEffect(() => {
    if (!isTemporaryChat && currentSession && activeSessionId !== currentSession.id) {
      setActiveSessionId(currentSession.id);
    }
  }, [currentSession, activeSessionId, isTemporaryChat]);

  const handleNewChat = () => {
    if (isTemporaryChat) {
      setTemporarySession({
        id: `temp_${Date.now()}`,
        title: 'Temporary chat',
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      return;
    }

    if (currentSession && currentSession.messages.length === 0) {
      return;
    }

    const existingEmpty = sessions.find((s) => s.messages.length === 0);
    if (existingEmpty) {
      setActiveSessionId(existingEmpty.id);
      return;
    }
    const newId = `session_${Date.now()}`;
    const newSession: ChatSession = {
      id: newId,
      title: 'New conversation',
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    setSessions((prev) => [newSession, ...prev]);
    setActiveSessionId(newId);
  };

  const handleDeleteSession = async (id: string) => {

    addDeletedSessionId(id);

    if (user && !user.isGuest) {
      try {
        await deleteDoc(doc(db, 'users', user.uid, 'sessions', id));
      } catch (err) {
        console.warn('Failed to delete session from Firestore:', err);
      }
    }

    const remaining = sessions.filter((s) => s.id !== id);
    if (remaining.length === 0) {
      const newId = `session_${Date.now()}`;
      const newSession: ChatSession = {
        id: newId,
        title: 'New conversation',
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      setSessions([newSession]);
      setActiveSessionId(newId);
      try {
        localStorage.setItem('omniz_sessions', JSON.stringify([newSession]));
        localStorage.setItem('omniz_active_session', newId);
      } catch {}
      return;
    }

    setSessions(remaining);
    try {
      localStorage.setItem('omniz_sessions', JSON.stringify(remaining));
    } catch {}

    if (activeSessionId === id) {
      setActiveSessionId(remaining[0].id);
      try {
        localStorage.setItem('omniz_active_session', remaining[0].id);
      } catch {}
    }
  };

  const handleRenameSession = async (id: string, newTitle: string) => {
    const cleaned = cleanTitle(newTitle);
    setSessions((prev) =>
      prev.map((s) => (s.id === id ? { ...s, title: cleaned, updatedAt: Date.now() } : s))
    );
    if (user && !user.isGuest) {
      try {
        await setDoc(
          doc(db, 'users', user.uid, 'sessions', id),
          { title: cleaned, updatedAt: Date.now() },
          { merge: true }
        );
      } catch (err) {
        console.warn('Failed to update session title in Firestore:', err);
      }
    }
  };

  const handleTogglePinSession = async (id: string) => {
    let nextPinnedState = false;
    setSessions((prev) => {
      const updated = prev.map((s) => {
        if (s.id === id) {
          nextPinnedState = !s.isPinned;
          return {
            ...s,
            isPinned: nextPinnedState,
            pinnedAt: nextPinnedState ? Date.now() : undefined,
          };
        }
        return s;
      });
      try {
        localStorage.setItem('omniz_sessions', JSON.stringify(updated));
      } catch {}
      return updated;
    });

    if (user && !user.isGuest) {
      try {
        await setDoc(
          doc(db, 'users', user.uid, 'sessions', id),
          { isPinned: nextPinnedState, pinnedAt: nextPinnedState ? Date.now() : null },
          { merge: true }
        );
      } catch (err) {
        console.warn('Failed to update session pin status in Firestore:', err);
      }
    }
  };

  const handleSendMessage = async (
    text: string, 
    attachments: Attachment[] = []
  ) => {
    if (!text && attachments.length === 0) return;

    const targetSessionId = currentSession?.id || activeSessionId || INITIAL_SESSION_ID;
    const currentMessages = Array.isArray(currentSession?.messages) ? currentSession.messages : [];

    const userMessage: ChatMessage = {
      id: `msg_${Date.now()}_u`,
      role: 'user',
      content: text,
      timestamp: Date.now(),
      attachments,
    };

    const isFirstMessage = currentMessages.length === 0;
    const cleanPromptText = cleanTitle(text);
    const newTitle = isFirstMessage
      ? cleanPromptText
        ? cleanPromptText.slice(0, 35) + (cleanPromptText.length > 35 ? '...' : '')
        : 'Attachment Query'
      : cleanTitle(currentSession?.title || 'Conversation');

    const updatedMessages = [...currentMessages, userMessage];

    if (isTemporaryChat) {
      setTemporarySession((prev) => ({
        ...prev,
        messages: updatedMessages,
        updatedAt: Date.now(),
      }));
    } else {
      setSessions((prev) => {
        const exists = prev.some((s) => s.id === targetSessionId);
        if (!exists) {
          return [
            {
              id: targetSessionId,
              title: newTitle,
              messages: updatedMessages,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            },
            ...prev,
          ];
        }
        return prev.map((s) =>
          s.id === targetSessionId
            ? {
                ...s,
                title: newTitle,
                messages: updatedMessages,
                updatedAt: Date.now(),
              }
            : s
        );
      });

      if (activeSessionId !== targetSessionId) {
        setActiveSessionId(targetSessionId);
      }
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    abortControllerRef.current = new AbortController();
    setIsLoading(true);

    const assistantMsgId = `msg_${Date.now()}_a`;
    const updateMessageInSession = (updater: (msgs: ChatMessage[]) => ChatMessage[]) => {
      if (isTemporaryChat) {
        setTemporarySession((prev) => ({
          ...prev,
          messages: updater(prev.messages),
          updatedAt: Date.now(),
        }));
      } else {
        setSessions((prev) =>
          prev.map((s) =>
            s.id === targetSessionId
              ? {
                  ...s,
                  messages: updater(Array.isArray(s.messages) ? s.messages : updatedMessages),
                  updatedAt: Date.now(),
                }
              : s
          )
        );
      }
    };

    try {
      const initialAssistantMessage: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        timestamp: Date.now(),
        sources: [],
        webSearchQueries: [],
        vectorMemories: [],
        codeBlocks: [],
        images: [],
        isStreaming: true,
      };

      // Immediately render the assistant bubble for instant UI feedback
      updateMessageInSession((msgs) => [...msgs, initialAssistantMessage]);

      // Retrieve user's cloud Firestore memories when signed in and not in temporary chat
      let cloudMemories: any[] = [];
      if (user && !user.isGuest && !isTemporaryChat && text.trim()) {
        try {
          cloudMemories = await queryCloudMemories(user.uid, text, 4);
        } catch {}
      }

      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'text/event-stream, application/json',
        },
        signal: abortControllerRef.current.signal,
        body: JSON.stringify({
          message: text,
          history: updatedMessages.slice(-6).map((m) => ({
            role: m.role,
            content: typeof m.content === 'string' ? m.content.slice(0, 1500) : '',
          })),
          attachments,
          cloudMemories,
          enableSearch,
          enableMemory: !isTemporaryChat,
          deepThinking: (deepThinkingEnabled && (selectedModel === 'omni-z-flash' || selectedModel === 'omni-z-autonomous-builder')) || selectedModel === 'omni-z-think',
          cognitiveMode: selectedModel,
          userName: user?.displayName ? user.displayName.split(' ')[0] : undefined,
          stream: true,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        let errMessage = errorData.error || `HTTP error! status: ${response.status}`;
        try {
          const parsed = JSON.parse(errMessage);
          if (parsed?.error?.message) {
            errMessage = parsed.error.message;
          }
        } catch {}
        throw new Error(errMessage);
      }

      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('text/event-stream') && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let accumulatedText = '';
        let accumulatedThoughts = '';
        let finalData: any = null;
        let streamError: string | null = null;

        let sseBuffer = '';
        let rafId: number | null = null;
        const scheduleStreamRender = () => {
          if (rafId !== null) return;
          rafId = requestAnimationFrame(() => {
            rafId = null;
            const currentText = accumulatedText;
            const currentThoughts = accumulatedThoughts;
            updateMessageInSession((msgs) =>
              msgs.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content: currentText,
                      ...(currentThoughts ? { thinkingProcess: currentThoughts } : {}),
                    }
                  : m
              )
            );
          });
        };

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            sseBuffer += decoder.decode(value, { stream: true });
            const lines = sseBuffer.split('\n');
            sseBuffer = lines.pop() || '';

            let dirty = false;
            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (line.startsWith('data: ')) {
                try {
                  const parsed = JSON.parse(line.slice(6));
                  if (parsed.type === 'thought') {
                    accumulatedThoughts += parsed.text;
                    dirty = true;
                  } else if (parsed.type === 'chunk') {
                    accumulatedText += parsed.text;
                    dirty = true;
                  } else if (parsed.type === 'done') {
                    finalData = parsed;
                  } else if (parsed.type === 'error') {
                    streamError = parsed.error || 'A streaming error occurred';
                  }
                } catch {}
              }
            }
            if (dirty) {
              scheduleStreamRender();
            }
          }
        } finally {
          if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
        }

        if (streamError && !accumulatedText && !finalData?.text) {
          throw new Error(streamError);
        }

        const resolvedText = finalData?.text || accumulatedText || "I'm ready to help. What would you like to explore next?";
        const resolvedThoughts = finalData?.thinkingProcess || accumulatedThoughts.trim() || undefined;
        const assistantMessage: ChatMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: resolvedText,
          timestamp: Date.now(),
          sources: finalData?.sources || [],
          webSearchQueries: finalData?.webSearchQueries || [],
          vectorMemories: finalData?.vectorMemories || cloudMemories || [],
          codeBlocks: finalData?.codeBlocks || [],
          images: finalData?.images || [],
          imagePrompt: finalData?.imagePrompt || undefined,
          thinkingProcess: resolvedThoughts,
          autoSavedMemory: finalData?.autoSavedMemory || null,
          isStreaming: false,
        };

        updateMessageInSession((msgs) =>
          msgs.map((m) => (m.id === assistantMsgId ? assistantMessage : m))
        );

        if (user && !user.isGuest && !isTemporaryChat && finalData?.autoSavedMemory) {
          saveCloudMemory(user.uid, finalData.autoSavedMemory, 'user_memory').catch(() => {});
        }
      } else {
        const data = await response.json();

        const assistantMessage: ChatMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: data.text || data.reply || "I'm ready to help. What would you like to explore next?",
          timestamp: Date.now(),
          sources: data.sources || [],
          webSearchQueries: data.webSearchQueries || [],
          vectorMemories: data.vectorMemories || data.recalledMemories || cloudMemories || [],
          codeBlocks: data.codeBlocks || [],
          images: data.images || [],
          imagePrompt: data.imagePrompt || undefined,
          thinkingProcess: data.thinkingProcess || undefined,
          autoSavedMemory: data.autoSavedMemory || null,
          isStreaming: false,
        };

        updateMessageInSession((msgs) =>
          msgs.map((m) => (m.id === assistantMsgId ? assistantMessage : m))
        );

        if (user && !user.isGuest && !isTemporaryChat && data.autoSavedMemory) {
          saveCloudMemory(user.uid, data.autoSavedMemory, 'user_memory').catch(() => {});
        }
      }
    } catch (err: any) {
      if (err.name === 'AbortError' || err.message?.includes('aborted') || err.message?.includes('AbortError')) {
        updateMessageInSession((msgs) =>
          msgs.map((m) => (m.id === assistantMsgId ? { ...m, isStreaming: false } : m))
        );
        return;
      }
      console.error('Chat error:', err);
      const errorContent = `### Request Error\n${err.message || 'Please check your connection and try again.'}`;
      updateMessageInSession((msgs) =>
        msgs.map((m) =>
          m.id === assistantMsgId
            ? { ...m, content: errorContent, isStreaming: false }
            : m
        )
      );
    } finally {
      setIsLoading(false);
      abortControllerRef.current = null;
    }
  };

  const handleAdoptArenaWinner = (winnerContent: string, modelName: string) => {
    const adoptedMsg: ChatMessage = {
      id: `msg_arena_${Date.now()}`,
      role: 'assistant',
      content: `**[Adopted from ${modelName} in Arena Duel]**\n\n${winnerContent}`,
      timestamp: Date.now(),
    };

    setSessions((prev) =>
      prev.map((s) =>
        s.id === currentSession.id
          ? {
              ...s,
              messages: [...s.messages, adoptedMsg],
              updatedAt: Date.now(),
            }
          : s
      )
    );
    setCurrentView('chat');
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#131314] text-[#e3e3e3] font-sans selection:bg-[#8ab4f8]/30 selection:text-white">

      <Sidebar
        isOpen={sidebarOpen}
        onToggle={() => setSidebarOpen(!sidebarOpen)}
        onClose={() => setSidebarOpen(false)}
        onOpen={() => setSidebarOpen(true)}
        sessions={sessions}
        activeSessionId={activeSessionId}
        onSelectSession={(id) => {
          if (isTemporaryChat) {
            setIsTemporaryChat(false);
          }
          setActiveSessionId(id);
          setCurrentView('chat');
          if (typeof window !== 'undefined' && window.innerWidth < 768) {
            setSidebarOpen(false);
          }
        }}
        onNewChat={() => {
          handleNewChat();
          setCurrentView('chat');
          if (typeof window !== 'undefined' && window.innerWidth < 768) {
            setSidebarOpen(false);
          }
        }}
        onDeleteSession={handleDeleteSession}
        onRenameSession={handleRenameSession}
        onTogglePinSession={handleTogglePinSession}
      />

      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden relative z-0 bg-[#131314]">

        <Header
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
          currentView={currentView}
          onSwitchView={(v) => setCurrentView(v)}
          isTemporaryChat={isTemporaryChat}
          onToggleTemporaryChat={handleToggleTemporaryChat}
        />

        {currentView === 'arena' ? (
          <ArenaView
            onAdoptWinner={handleAdoptArenaWinner}
            onExitArena={() => setCurrentView('chat')}
          />
        ) : (
          <ChatView
            key={isTemporaryChat ? 'temporary_chat_mode' : currentSession.id}
            sessionId={currentSession.id}
            messages={currentSession.messages}
            onSendMessage={handleSendMessage}
            isLoading={isLoading}
            enableSearch={enableSearch}
            selectedModel={selectedModel}
            onSelectModel={setSelectedModel}
            deepThinkingEnabled={deepThinkingEnabled}
            onToggleDeepThinking={setDeepThinkingEnabled}
            onStopGeneration={handleStopGeneration}
            isTemporaryChat={isTemporaryChat}
            onTurnOffTemporaryChat={handleTurnOffTemporaryChat}
          />
        )}
      </div>
    </div>
  );
}
