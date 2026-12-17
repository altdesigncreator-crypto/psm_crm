import React, { createContext, useContext, useEffect, useMemo, useState, useCallback } from 'react';
import { supabase } from '@/db/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { toast } from 'sonner';
import type { NotificationType } from '@/types';
import { playNotificationAlert } from '@/lib/notificationAlert';

export interface Notification {
  id: string;
  title: string;
  message: string;
  type: NotificationType;
  leadId?: string;
  enquiryId?: string;
  name?: string;
  phone?: string;
  date?: string;
  timestamp?: string;
  isRead: boolean;
  source: 'db';
}

interface NotificationsContextType {
  notifications: Notification[];
  unreadCount: number;
  markAsRead: (id: string) => void;
  markAllAsRead: () => void;
}

const NotificationsContext = createContext<NotificationsContextType | undefined>(undefined);

export function NotificationsProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [dbNotifications, setDbNotifications] = useState<Notification[]>([]);

  useEffect(() => {
    if (!user?.id) { setDbNotifications([]); return; }
    let active = true;
    let realtimeConnected = false;
    let knownIds: Set<string> | null = null;

    const load = async (announceNew = false) => {
      const { data } = await supabase.from('notifications').select('*').order('created_at', { ascending: false }).limit(50);
      if (!active || !data) return;
      const mapped: Notification[] = data.map((n: any) => ({
        id: n.id, title: n.title, message: n.body || '', type: n.type, leadId: n.related_lead_id || undefined,
        enquiryId: n.related_enquiry_id || undefined,
        timestamp: n.created_at, isRead: n.is_read, source: 'db',
      }));

      // When Realtime WebSocket is blocked (no VPN on Netlify proxy),
      // surface newly polled unread notifications with the same toast + sound.
      if (announceNew && knownIds) {
        const freshUnread = mapped.filter((n) => !n.isRead && !knownIds!.has(n.id));
        if (freshUnread.length > 0) {
          const newest = freshUnread[0];
          toast.info(newest.title, { description: newest.message || undefined });
          playNotificationAlert();
        }
      }
      knownIds = new Set(mapped.map((n) => n.id));
      setDbNotifications(mapped);
    };
    load(false);

    const channel = supabase
      .channel(`notifications-${user.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `recipient_id=eq.${user.id}` }, (payload) => {
        const n = payload.new as any;
        toast.info(n.title, { description: n.body || undefined });
        playNotificationAlert();
        load(false);
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'notifications', filter: `recipient_id=eq.${user.id}` }, () => load(false))
      .subscribe((status) => {
        realtimeConnected = status === 'SUBSCRIBED';
      });

    // Graceful fallback when wss://*.supabase.co is blocked without VPN:
    // poll gently while the tab is visible and Realtime isn't subscribed.
    const pollIfDegraded = () => {
      if (document.visibilityState === 'visible' && !realtimeConnected) {
        void load(true);
      }
    };
    const pollTimer = window.setInterval(pollIfDegraded, 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load(!realtimeConnected);
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      active = false;
      window.clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(channel);
    };
  }, [user?.id]);

  const notifications = useMemo(() => {
    return [...dbNotifications].sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
  }, [dbNotifications]);

  const unreadCount = useMemo(() => notifications.filter((n) => !n.isRead).length, [notifications]);

  const markAsRead = useCallback(async (id: string) => {
    await supabase.from('notifications').update({ is_read: true }).eq('id', id);
    setDbNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
  }, []);

  const markAllAsRead = useCallback(async () => {
    const unread = dbNotifications.filter((n) => !n.isRead);
    if (unread.length > 0) await supabase.from('notifications').update({ is_read: true }).in('id', unread.map((n) => n.id));
    setDbNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
  }, [dbNotifications]);

  return (
    <NotificationsContext.Provider value={{ notifications, unreadCount, markAsRead, markAllAsRead }}>
      {children}
    </NotificationsContext.Provider>
  );
}

export function useNotifications() {
  const context = useContext(NotificationsContext);
  if (!context) {
    return { notifications: [], unreadCount: 0, markAsRead: () => {}, markAllAsRead: () => {} };
  }
  return context;
}
