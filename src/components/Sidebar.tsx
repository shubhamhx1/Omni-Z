import React, { useState, useEffect, useRef } from 'react';
import { 
  SquarePen, 
  Search, 
  Trash2, 
  Edit2, 
  Check, 
  X, 
  PanelLeftClose, 
  ChevronLeft,
  LogOut,
  MoreVertical,
  Pin
} from 'lucide-react';
import { ChatSession } from '../types';
import { DnaRingLogo } from './DnaRingLogo';
import { useAuth } from '../context/AuthContext';
import { GoogleIcon } from './GoogleIcon';
import { Tooltip } from './Tooltip';

interface SidebarProps {
  isOpen: boolean;
  onToggle: () => void;
  onClose?: () => void;
  onOpen?: () => void;
  sessions: ChatSession[];
  activeSessionId: string;
  onSelectSession: (id: string) => void;
  onNewChat: () => void;
  onDeleteSession: (id: string) => void;
  onRenameSession: (id: string, newTitle: string) => void;
  onTogglePinSession?: (id: string) => void;
}

export const cleanTitle = (str: string): string => {
  if (!str) return '';
  return str
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
};

export const Sidebar: React.FC<SidebarProps> = ({
  isOpen,
  onToggle,
  onClose,
  onOpen,
  sessions,
  activeSessionId,
  onSelectSession,
  onNewChat,
  onDeleteSession,
  onRenameSession,
  onTogglePinSession,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const { user, loginWithGoogle, logout } = useAuth();

  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window !== 'undefined') return window.innerWidth < 768;
    return false;
  });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragOffset, setDragOffset] = useState<number>(0);

  const sidebarRef = useRef<HTMLElement>(null);
  const startXRef = useRef<number>(0);
  const startYRef = useRef<number>(0);
  const startTimeRef = useRef<number>(0);
  const directionLockedRef = useRef<'horizontal' | 'vertical' | null>(null);
  const isEdgeDragRef = useRef<boolean>(false);
  const pointerStartRef = useRef<{ x: number; y: number; time: number } | null>(null);

  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth < 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const handleClose = () => {
    if (onClose) {
      onClose();
    } else {
      onToggle();
    }
  };

  const handleOpen = () => {
    if (onOpen) {
      onOpen();
    } else {
      onToggle();
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (!isMobile) return;
    const touch = e.touches[0];
    startXRef.current = touch.clientX;
    startYRef.current = touch.clientY;
    startTimeRef.current = Date.now();
    directionLockedRef.current = null;
    isEdgeDragRef.current = false;
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!isMobile) return;
    const touch = e.touches[0];
    const diffX = touch.clientX - startXRef.current;
    const diffY = touch.clientY - startYRef.current;

    if (!directionLockedRef.current) {
      if (Math.hypot(diffX, diffY) > 8) {
        if (Math.abs(diffX) > Math.abs(diffY)) {
          directionLockedRef.current = 'horizontal';
          setIsDragging(true);
        } else {
          directionLockedRef.current = 'vertical';
          return;
        }
      } else {
        return;
      }
    }

    if (directionLockedRef.current === 'horizontal') {
      if (e.cancelable) e.preventDefault();
      const width = sidebarRef.current?.offsetWidth || 256;
      if (diffX < 0) {

        setDragOffset(Math.max(-width, diffX));
      } else {

        setDragOffset(Math.min(18, diffX * 0.15));
      }
    }
  };

  const handleTouchEnd = () => {
    if (!isMobile || !isDragging) {
      setIsDragging(false);
      setDragOffset(0);
      directionLockedRef.current = null;
      return;
    }

    const elapsed = Math.max(1, Date.now() - startTimeRef.current);
    const velocity = dragOffset / elapsed; 

    if (dragOffset < -50 || velocity < -0.25) {
      handleClose();
    }

    setIsDragging(false);
    setDragOffset(0);
    directionLockedRef.current = null;
  };

  const handleEdgeTouchStart = (e: React.TouchEvent) => {
    if (!isMobile) return;
    const touch = e.touches[0];
    startXRef.current = touch.clientX;
    startYRef.current = touch.clientY;
    startTimeRef.current = Date.now();
    directionLockedRef.current = null;
    isEdgeDragRef.current = true;
  };

  const handleEdgeTouchMove = (e: React.TouchEvent) => {
    if (!isMobile) return;
    const touch = e.touches[0];
    const diffX = touch.clientX - startXRef.current;
    const diffY = touch.clientY - startYRef.current;

    if (!directionLockedRef.current) {
      if (Math.hypot(diffX, diffY) > 8) {
        if (Math.abs(diffX) > Math.abs(diffY) && diffX > 0) {
          directionLockedRef.current = 'horizontal';
          setIsDragging(true);
        } else {
          directionLockedRef.current = 'vertical';
          return;
        }
      } else {
        return;
      }
    }

    if (directionLockedRef.current === 'horizontal') {
      if (e.cancelable) e.preventDefault();
      const width = 256;

      const offset = Math.min(width, Math.max(0, diffX)) - width;
      setDragOffset(offset);
    }
  };

  const handleEdgeTouchEnd = () => {
    if (!isMobile || !isDragging || !isEdgeDragRef.current) {
      setIsDragging(false);
      setDragOffset(0);
      isEdgeDragRef.current = false;
      directionLockedRef.current = null;
      return;
    }

    const width = 256;
    const movedRight = width + dragOffset; 
    const elapsed = Math.max(1, Date.now() - startTimeRef.current);
    const velocity = movedRight / elapsed;

    if (movedRight > 55 || velocity > 0.25) {
      handleOpen();
    }

    setIsDragging(false);
    setDragOffset(0);
    isEdgeDragRef.current = false;
    directionLockedRef.current = null;
  };

  const handlePointerDownHandle = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    pointerStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      time: Date.now(),
    };
    setIsDragging(true);
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {}
  };

  const handlePointerMoveHandle = (e: React.PointerEvent) => {
    if (!pointerStartRef.current) return;
    const diffX = e.clientX - pointerStartRef.current.x;
    const width = sidebarRef.current?.offsetWidth || 256;
    if (diffX < 0) {
      setDragOffset(Math.max(-width, diffX));
    } else {
      setDragOffset(Math.min(18, diffX * 0.15));
    }
  };

  const handlePointerUpHandle = (e: React.PointerEvent) => {
    if (!pointerStartRef.current) return;
    const diffX = e.clientX - pointerStartRef.current.x;
    const elapsed = Math.max(1, Date.now() - pointerStartRef.current.time);
    const velocity = diffX / elapsed;
    pointerStartRef.current = null;
    setIsDragging(false);

    if (diffX < -50 || velocity < -0.25) {
      handleClose();
    }
    setDragOffset(0);
  };

  useEffect(() => {
    const handleCloseMenu = () => setMenuOpenId(null);
    window.addEventListener('click', handleCloseMenu);
    return () => window.removeEventListener('click', handleCloseMenu);
  }, []);

  const handleStartRename = (session: ChatSession, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingId(session.id);
    setEditTitle(session.title);
  };

  const handleSaveRename = (id: string, e?: React.SyntheticEvent) => {
    if (e) e.stopPropagation();
    if (editTitle.trim()) {
      onRenameSession(id, editTitle.trim());
    }
    setEditingId(null);
  };

  const handleSearchClick = () => {
    if (!isOpen) {
      onToggle();
      setSearchOpen(true);
    } else {
      setSearchOpen((prev) => !prev);
    }
  };

  const filteredSessions = sessions.filter(
    (s) => s.messages.length > 0 && s.title.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const pinnedSessions = filteredSessions.filter((s) => Boolean(s.isPinned));
  const recentSessions = filteredSessions.filter((s) => !s.isPinned);

  const renderChatItem = (session: ChatSession) => {
    const isActive = session.id === activeSessionId;
    const isEditing = editingId === session.id;

    return (
      <div
        key={session.id}
        onClick={() => {
          setMenuOpenId(null);
          onSelectSession(session.id);
        }}
        className={`group relative flex items-center justify-between min-h-[32px] px-[10px] py-[6px] rounded-full text-[13px] leading-snug transition-colors duration-150 cursor-pointer select-none ${
          isActive
            ? 'bg-[#282a2c] text-[#f1f3f4] font-medium'
            : 'text-[#9aa0a6] hover:text-[#e3e3e3] hover:bg-[#202124]'
        }`}
      >
        <div className="truncate flex-1 min-w-0 pr-1 flex items-center gap-1.5">
          {session.isPinned && (
            <Pin className="w-3 h-3 text-[#8ab4f8] fill-[#8ab4f8]/30 shrink-0" />
          )}
          {isEditing ? (
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSaveRename(session.id, e);
                if (e.key === 'Escape') setEditingId(null);
              }}
              autoFocus
              onClick={(e) => e.stopPropagation()}
              className="bg-[#131314] border border-[#8ab4f8] rounded-full px-2.5 py-0.5 text-xs text-white focus:outline-none w-full"
            />
          ) : (
            <span className="truncate block font-normal text-[13px]" title={cleanTitle(session.title)}>
              {cleanTitle(session.title)}
            </span>
          )}
        </div>

        {!isEditing && (
          <div className="relative shrink-0 flex items-center gap-0.5">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpenId(menuOpenId === session.id ? null : session.id);
              }}
              className={`p-0.5 rounded-full text-[#9aa0a6] hover:text-white hover:bg-[#3c4043] transition-colors cursor-pointer ${
                menuOpenId === session.id
                  ? 'opacity-100 bg-[#3c4043] text-white'
                  : 'opacity-0 group-hover:opacity-100'
              }`}
              aria-label="More options"
            >
              <MoreVertical className="w-3.5 h-3.5" />
            </button>

            {menuOpenId === session.id && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-8 z-50 w-36 py-1 bg-[#282a2c] border border-[#3c4043] rounded-xl shadow-2xl animate-in fade-in zoom-in-95"
              >
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuOpenId(null);
                    onTogglePinSession?.(session.id);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-[#e3e3e3] hover:text-white hover:bg-[#3c4043] transition-colors cursor-pointer text-left"
                >
                  <Pin className={`w-3.5 h-3.5 ${session.isPinned ? 'text-[#8ab4f8] fill-[#8ab4f8]/30' : 'text-[#9aa0a6]'}`} />
                  <span>{session.isPinned ? 'Unpin chat' : 'Pin chat'}</span>
                </button>
                <button
                  onClick={(e) => {
                    setMenuOpenId(null);
                    handleStartRename(session, e);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-[#e3e3e3] hover:text-white hover:bg-[#3c4043] transition-colors cursor-pointer text-left"
                >
                  <Edit2 className="w-3.5 h-3.5 text-[#9aa0a6]" />
                  <span>Rename</span>
                </button>
                <button
                  onClick={(e) => {
                    setMenuOpenId(null);
                    onDeleteSession(session.id);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-xs text-red-400 hover:text-red-300 hover:bg-[#3c4043] transition-colors cursor-pointer text-left"
                >
                  <Trash2 className="w-3.5 h-3.5 text-red-400" />
                  <span>Delete</span>
                </button>
              </div>
            )}
          </div>
        )}

        {isEditing && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={(e) => handleSaveRename(session.id, e)}
              className="p-1 hover:text-white cursor-pointer"
            >
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setEditingId(null);
              }}
              className="p-1 hover:text-neutral-400 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <>

      <div
        onClick={handleClose}
        onTouchStart={isOpen ? handleTouchStart : undefined}
        onTouchMove={isOpen ? handleTouchMove : undefined}
        onTouchEnd={isOpen ? handleTouchEnd : undefined}
        onTouchCancel={isOpen ? handleTouchEnd : undefined}
        style={
          isMobile && isDragging
            ? {
                opacity: isOpen
                  ? Math.max(0, 1 - Math.abs(dragOffset) / 256)
                  : Math.max(0, Math.min(1, (256 + dragOffset) / 256)),
                transition: 'none',
              }
            : undefined
        }
        className={`fixed inset-0 z-40 bg-black/60 backdrop-blur-xs md:hidden transition-opacity duration-300 ease-in-out ${
          isOpen || (isMobile && isDragging && isEdgeDragRef.current)
            ? 'opacity-100 pointer-events-auto'
            : 'opacity-0 pointer-events-none'
        }`}
      />

      <aside
        ref={sidebarRef}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        style={
          isMobile && isDragging
            ? {
                transform: `translateX(${dragOffset}px)`,
                transition: 'none',
              }
            : undefined
        }
        className={`
          fixed md:relative inset-y-0 left-0 z-40 md:z-40 h-full
          bg-[#18191b] flex flex-col select-none border-r border-[#27282b]
          transition-[width,transform] duration-300 ease-[cubic-bezier(0.2,0,0,1)]
          shrink-0 shadow-2xl md:shadow-none
          touch-pan-y
          ${
            isOpen || (isMobile && isDragging && isEdgeDragRef.current)
              ? 'w-64 translate-x-0 overflow-visible md:overflow-hidden'
              : 'w-0 -translate-x-full md:w-[68px] md:translate-x-0 overflow-hidden md:overflow-visible'
          }
        `}
      >

        <div
          className={`w-[68px] h-full flex flex-col items-center py-3.5 justify-between shrink-0 transition-opacity duration-200 overflow-visible relative z-40 ${
            isOpen || (isMobile && isDragging && isEdgeDragRef.current) ? 'hidden' : 'flex'
          }`}
        >

          <div className="flex flex-col items-center gap-4 w-full overflow-visible">

            <div className="relative group flex items-center justify-center w-full">
              <button
                onClick={onToggle}
                className="w-10 h-10 rounded-full hover:bg-[#282a2c] text-[#e3e3e3] hover:text-white transition-all cursor-pointer flex items-center justify-center active:scale-95 shrink-0"
                aria-label="Expand sidebar"
              >
                <DnaRingLogo className="w-6 h-6 group-hover:scale-110 transition-transform" />
              </button>
              <div className="absolute left-[46px] top-1/2 -translate-y-1/2 pl-2.5 z-50 pointer-events-none group-hover:pointer-events-auto">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggle();
                  }}
                  className="
                    flex items-center px-4 py-2 rounded-[18px]
                    bg-[#e3e3e3] hover:bg-white active:bg-[#d4d6d8]
                    text-[#1f1f1f] text-sm font-medium tracking-tight whitespace-nowrap
                    shadow-[0_6px_26px_rgba(0,0,0,0.5)] border border-black/5
                    cursor-pointer select-none transition-all duration-200
                    ease-[cubic-bezier(0.16,1,0.3,1)] origin-left
                    opacity-0 -translate-x-3 scale-90
                    group-hover:opacity-100 group-hover:translate-x-0 group-hover:scale-100
                    hover:shadow-[0_8px_32px_rgba(0,0,0,0.55)]
                  "
                >
                  Expand sidebar
                </button>
              </div>
            </div>

            <div className="flex flex-col items-center gap-1.5 w-full px-2 overflow-visible">

              <div className="relative group flex items-center justify-center w-full">
                <button
                  onClick={onNewChat}
                  className="w-10 h-10 rounded-full bg-[#1e1f20] hover:bg-[#282a2c] text-[#e3e3e3] hover:text-white transition-all duration-200 cursor-pointer flex items-center justify-center active:scale-95 shadow-xs shrink-0"
                  aria-label="New chat"
                >
                  <svg
                    className="w-5 h-5 transition-transform duration-200 group-hover:scale-105"
                    viewBox="0 0 24 24"
                    fill="none"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <defs>
                      <linearGradient id="newChatPenGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                        <stop offset="0%" stopColor="#78a9ff" />
                        <stop offset="60%" stopColor="#8ab4f8" />
                        <stop offset="100%" stopColor="#f87171" />
                      </linearGradient>
                    </defs>
                    <path
                      d="M7 16.5c-2.2-1.5-3-4.2-2-6.5 1.2-2.8 4.2-4.5 7.5-4 3 .5 5.5 2.8 6 5.8"
                      stroke="url(#newChatPenGrad)"
                    />
                    <path
                      d="M17 3.5a2.121 2.121 0 0 1 3 3L8.5 18 4 19l1-4.5L17 3.5z"
                      stroke="url(#newChatPenGrad)"
                    />
                  </svg>
                </button>

                <div className="absolute left-[46px] top-1/2 -translate-y-1/2 pl-2.5 z-50 pointer-events-none group-hover:pointer-events-auto">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onNewChat();
                    }}
                    className="
                      flex items-center px-4 py-2 rounded-[18px]
                      bg-[#e3e3e3] hover:bg-white active:bg-[#d4d6d8]
                      text-[#1f1f1f] text-sm font-medium tracking-tight whitespace-nowrap
                      shadow-[0_6px_26px_rgba(0,0,0,0.5)] border border-black/5
                      cursor-pointer select-none transition-all duration-200
                      ease-[cubic-bezier(0.16,1,0.3,1)] origin-left
                      opacity-0 -translate-x-3 scale-90
                      group-hover:opacity-100 group-hover:translate-x-0 group-hover:scale-100
                      hover:shadow-[0_8px_32px_rgba(0,0,0,0.55)]
                    "
                  >
                    New chat
                  </button>
                </div>
              </div>

              <div className="relative group flex items-center justify-center w-full">
                <button
                  onClick={handleSearchClick}
                  className="w-10 h-10 rounded-full hover:bg-[#282a2c] text-[#c4c7c5] hover:text-white transition-all duration-200 cursor-pointer flex items-center justify-center active:scale-95 shrink-0"
                  aria-label="Search history"
                >
                  <Search className="w-5 h-5 text-[#9aa0a6] transition-transform duration-200 group-hover:scale-105" />
                </button>
                <div className="absolute left-[46px] top-1/2 -translate-y-1/2 pl-2.5 z-50 pointer-events-none group-hover:pointer-events-auto">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSearchClick();
                    }}
                    className="
                      flex items-center px-4 py-2 rounded-[18px]
                      bg-[#e3e3e3] hover:bg-white active:bg-[#d4d6d8]
                      text-[#1f1f1f] text-sm font-medium tracking-tight whitespace-nowrap
                      shadow-[0_6px_26px_rgba(0,0,0,0.5)] border border-black/5
                      cursor-pointer select-none transition-all duration-200
                      ease-[cubic-bezier(0.16,1,0.3,1)] origin-left
                      opacity-0 -translate-x-3 scale-90
                      group-hover:opacity-100 group-hover:translate-x-0 group-hover:scale-100
                      hover:shadow-[0_8px_32px_rgba(0,0,0,0.55)]
                    "
                  >
                    Search history
                  </button>
                </div>
              </div>
            </div>
          </div>

          {user ? (
            <div className="relative group flex items-center justify-center w-full">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'User'}
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-full object-cover border border-white/20 shrink-0 shadow-sm cursor-pointer hover:border-white/50 transition-colors"
                />
              ) : (
                <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-blue-500 to-purple-600 flex items-center justify-center text-white text-xs font-bold shrink-0 shadow-sm cursor-pointer">
                  {(user.displayName?.[0] || user.email?.[0] || 'U').toUpperCase()}
                </div>
              )}
              <div className="absolute left-[46px] top-1/2 -translate-y-1/2 pl-2.5 z-50 pointer-events-none group-hover:pointer-events-auto">
                <div className="
                  flex items-center gap-2 px-3.5 py-2 rounded-[18px]
                  bg-[#e3e3e3] text-[#1f1f1f] text-xs font-medium tracking-tight whitespace-nowrap
                  shadow-[0_6px_26px_rgba(0,0,0,0.5)] border border-black/5
                  select-none transition-all duration-200
                  ease-[cubic-bezier(0.16,1,0.3,1)] origin-left
                  opacity-0 -translate-x-3 scale-90
                  group-hover:opacity-100 group-hover:translate-x-0 group-hover:scale-100
                ">
                  <div className="w-2 h-2 rounded-full bg-[#34a853]" />
                  <span>{user.displayName || user.email}</span>
                </div>
              </div>
            </div>
          ) : (
            <div className="relative group flex items-center justify-center w-full">
              <button
                onClick={() => loginWithGoogle()}
                className="w-8 h-8 rounded-full bg-white hover:bg-gray-100 flex items-center justify-center text-gray-800 text-xs shrink-0 shadow-sm cursor-pointer transition-colors active:scale-95"
                title="Sign in with Google"
                aria-label="Sign in with Google"
              >
                <GoogleIcon className="w-4 h-4" />
              </button>
              <div className="absolute left-[46px] top-1/2 -translate-y-1/2 pl-2.5 z-50 pointer-events-none group-hover:pointer-events-auto">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    loginWithGoogle();
                  }}
                  className="
                    flex items-center gap-2 px-3.5 py-2 rounded-[18px]
                    bg-[#e3e3e3] hover:bg-white active:bg-[#d4d6d8]
                    text-[#1f1f1f] text-xs font-medium tracking-tight whitespace-nowrap
                    shadow-[0_6px_26px_rgba(0,0,0,0.5)] border border-black/5
                    cursor-pointer select-none transition-all duration-200
                    ease-[cubic-bezier(0.16,1,0.3,1)] origin-left
                    opacity-0 -translate-x-3 scale-90
                    group-hover:opacity-100 group-hover:translate-x-0 group-hover:scale-100
                  "
                >
                  <GoogleIcon className="w-3.5 h-3.5" />
                  <span>Sign in with Google</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <div
          className={`w-64 h-full flex flex-col shrink-0 transition-opacity duration-200 overflow-hidden ${
            isOpen || (isMobile && isDragging && isEdgeDragRef.current) ? 'flex' : 'hidden'
          }`}
        >

          <div className="px-3 pt-3.5 pb-2.5 flex items-center justify-between min-h-[44px]">
            <div className="flex items-center gap-2.5">
              <DnaRingLogo className="w-5 h-5 shrink-0" animate={true} glow={true} />
              <span className="font-semibold text-[15px] tracking-tight text-[#e3e3e3] select-none">
                Omni Z
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <div className="md:hidden flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-[#202124] text-[10px] text-[#9aa0a6] select-none border border-[#2d2f33]">
                <ChevronLeft className="w-3 h-3 text-[#8ab4f8] animate-pulse" />
                <span>Slide</span>
              </div>
              <Tooltip content="Collapse sidebar" position="bottom">
                <button
                  onClick={handleClose}
                  className="p-1.5 rounded-[8px] hover:bg-[#282a2c] text-[#9aa0a6] hover:text-[#e3e3e3] transition-colors cursor-pointer flex items-center justify-center"
                  aria-label="Collapse sidebar"
                >
                  <PanelLeftClose className="w-4 h-4" />
                </button>
              </Tooltip>
            </div>
          </div>

          <div className="px-3 pb-1.5">
            <button
              onClick={onNewChat}
              className="w-full flex items-center gap-3 px-3.5 py-2 min-h-[36px] rounded-full bg-[#1e1f20] hover:bg-[#282a2c] text-[#e3e3e3] text-[13px] font-medium transition-colors cursor-pointer shadow-2xs border border-[#2d2f33] active:scale-[0.99] select-none"
            >
              <div className="w-4 h-4 flex items-center justify-center shrink-0">
                <SquarePen className="w-4 h-4 text-[#8ab4f8]" />
              </div>
              <span>New chat</span>
            </button>
          </div>

          <div className="px-3 flex flex-col gap-1">
            <div>
              <button
                onClick={() => setSearchOpen(!searchOpen)}
                className="w-full flex items-center gap-3 px-3 py-1.5 min-h-[32px] rounded-full text-[13px] font-medium text-[#c4c7c5] hover:text-white hover:bg-[#282a2c] transition-colors cursor-pointer text-left select-none"
              >
                <div className="w-4 h-4 flex items-center justify-center shrink-0">
                  <Search className="w-4 h-4 text-[#9aa0a6]" />
                </div>
                <span className="truncate">Search history</span>
              </button>

              {searchOpen && (
                <div className="pt-1.5 px-0.5">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search chats..."
                    autoFocus
                    className="w-full bg-[#131314] border border-[#3c4043] rounded-full px-3 py-1.5 text-xs text-white placeholder-[#80868b] focus:outline-none focus:border-[#8ab4f8]"
                  />
                </div>
              )}
            </div>
          </div>

          <div className="px-3 pt-2.5 pb-1">
            <div className="border-t border-[#27282b]/40" />
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-2 scrollbar-none">
            {filteredSessions.length === 0 ? (
              <div>
                <div className="text-xs font-medium text-[#80868b] px-2.5 mb-[8px] select-none tracking-normal">
                  Recent
                </div>
                <div className="px-3 py-3 text-xs text-[#80868b] text-center italic">
                  {searchQuery ? 'No matching chats' : 'No chats yet'}
                </div>
              </div>
            ) : (
              <>
                {pinnedSessions.length > 0 && (
                  <div className="mb-2.5">
                    <div className="text-xs font-medium text-[#80868b] px-2.5 mb-[8px] select-none tracking-normal flex items-center gap-1.5">
                      <Pin className="w-3 h-3 text-[#8ab4f8] fill-[#8ab4f8]/30" />
                      <span>Pinned</span>
                    </div>
                    <div className="flex flex-col gap-1">
                      {pinnedSessions.map((session) => renderChatItem(session))}
                    </div>
                  </div>
                )}

                <div>
                  <div className="text-xs font-medium text-[#80868b] px-2.5 mb-[8px] select-none tracking-normal">
                    Recent
                  </div>
                  <div className="flex flex-col gap-1">
                    {recentSessions.length === 0 ? (
                      <div className="px-3 py-2 text-xs text-[#80868b] text-center italic">
                        {searchQuery ? 'No other matching chats' : 'No other chats'}
                      </div>
                    ) : (
                      recentSessions.map((session) => renderChatItem(session))
                    )}
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="p-3 border-t border-[#27282b] bg-[#18191b] shrink-0">
            {user ? (
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 truncate min-w-0">
                  {user.photoURL ? (
                    <img
                      src={user.photoURL}
                      alt={user.displayName || 'User'}
                      referrerPolicy="no-referrer"
                      className="w-8 h-8 rounded-full object-cover border border-white/20 shrink-0 shadow-sm"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-blue-500 to-purple-600 flex items-center justify-center text-white text-xs font-bold shrink-0 shadow-sm">
                      {(user.displayName?.[0] || user.email?.[0] || 'U').toUpperCase()}
                    </div>
                  )}
                  <div className="truncate">
                    <div className="text-xs font-semibold text-[#e3e3e3] truncate">
                      {user.displayName || 'User'}
                    </div>
                    <div className="text-[11px] text-[#80868b] truncate">
                      {user.email}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => logout()}
                  className="p-1.5 rounded-lg text-[#80868b] hover:text-red-400 hover:bg-[#282a2c] transition-colors cursor-pointer shrink-0"
                  title="Sign out"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => loginWithGoogle()}
                className="w-full flex items-center justify-center gap-2.5 py-2 px-3 rounded-xl bg-white hover:bg-gray-100 text-gray-900 text-xs font-semibold shadow-sm transition-all cursor-pointer active:scale-95"
              >
                <GoogleIcon className="w-4 h-4" />
                <span>Sign in with Google</span>
              </button>
            )}
          </div>
        </div>

        {(isOpen || (isMobile && isDragging && isEdgeDragRef.current)) && (
          <div
            onPointerDown={handlePointerDownHandle}
            onPointerMove={handlePointerMoveHandle}
            onPointerUp={handlePointerUpHandle}
            onPointerCancel={handlePointerUpHandle}
            className="md:hidden absolute -right-3.5 top-1/2 -translate-y-1/2 z-50 flex items-center justify-center py-6 px-1.5 cursor-grab active:cursor-grabbing touch-none select-none group"
            title="Slide left with finger to collapse"
            aria-label="Slide left with finger to collapse sidebar"
          >
            <div className="w-1.5 h-12 rounded-full bg-white/30 group-hover:bg-white/50 group-active:bg-white/80 shadow-[0_2px_12px_rgba(0,0,0,0.6)] backdrop-blur-xs transition-all flex items-center justify-center ring-1 ring-black/20">
              <div className="w-0.5 h-4 rounded-full bg-black/40" />
            </div>
          </div>
        )}
      </aside>

      {!isOpen && (
        <div
          onTouchStart={handleEdgeTouchStart}
          onTouchMove={handleEdgeTouchMove}
          onTouchEnd={handleEdgeTouchEnd}
          onTouchCancel={handleEdgeTouchEnd}
          className="fixed inset-y-0 left-0 w-6 z-30 md:hidden touch-none pointer-events-auto"
          aria-hidden="true"
          title="Slide right to open sidebar"
        />
      )}
    </>
  );
};
