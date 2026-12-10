import type { AuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import CredentialsProvider from "next-auth/providers/credentials";
import {
  backendFetchUnauthed,
  backendFetchWithInternalSecret,
} from "@/lib/backend-client";

interface BackendAuthUser {
  _id?: string;
  id?: string;
  name?: string;
  email?: string;
  image?: string;
  avatarUrl?: string;
  accountType?: string;
  isPlatformAdmin?: boolean;
  isSupportTeam?: boolean;
  preferences?: {
    language?: string;
    timezone?: string;
  };
}

export const authOptions: AuthOptions = {
  session: {
    strategy: "jwt",
  },
  pages: {
    signIn: "/login",
  },
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID || "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
    }),
    CredentialsProvider({
      name: "credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          return null;
        }

        try {
          const data = await backendFetchUnauthed<{
            success?: boolean;
            user?: BackendAuthUser;
          }>("/api/auth/login", {
            method: "POST",
            body: {
              email: credentials.email.toLowerCase().trim(),
              password: credentials.password,
            },
          });

          const user = data?.user;
          const uid = user?.id || user?._id;
          if (!user || !uid) {
            return null;
          }

          return {
            id: String(uid),
            name: user.name || "Manageo User",
            email: user.email || credentials.email.toLowerCase().trim(),
            image: user.image || user.avatarUrl || undefined,
            language: user.preferences?.language || "en",
            accountType: user.accountType || "individual",
            timezone: user.preferences?.timezone || "UTC",
            isPlatformAdmin: Boolean(user.isPlatformAdmin),
            isSupportTeam: Boolean(user.isSupportTeam),
          };
        } catch {
          return null;
        }
      },
    }),
  ],
  callbacks: {
    async signIn({ user, account }) {
      if (account?.provider === "google") {
        try {
          const data = await backendFetchWithInternalSecret<{
            success?: boolean;
            user?: BackendAuthUser;
          }>("/api/auth/google-sync", {
            method: "POST",
            body: {
              email: user.email?.toLowerCase().trim(),
              name: user.name || "User",
              image: user.image,
            },
          });

          const dbUser = data?.user;
          const uid = dbUser?.id || dbUser?._id;
          if (!dbUser || !uid) {
            return false;
          }

          user.id = String(uid);
          user.name = dbUser.name;
          user.image = dbUser.image || dbUser.avatarUrl;
          user.language = dbUser.preferences?.language || "en";
          user.accountType = dbUser.accountType || "individual";
          user.timezone = dbUser.preferences?.timezone || "UTC";
          (user as { isPlatformAdmin?: boolean }).isPlatformAdmin = Boolean(
            dbUser.isPlatformAdmin
          );
          (user as { isSupportTeam?: boolean }).isSupportTeam = Boolean(
            dbUser.isSupportTeam
          );
          return true;
        } catch (e) {
          console.error("Google signin backend sync failed", e);
          return false;
        }
      }
      return true;
    },
    async jwt({ token, user, trigger, session }) {
      if (user) {
        token.id = user.id;
        token.name = user.name;
        token.image = user.image;
        token.language = user.language;
        token.accountType = user.accountType;
        token.timezone = user.timezone;
        token.isPlatformAdmin = Boolean(
          (user as { isPlatformAdmin?: boolean }).isPlatformAdmin
        );
        token.isSupportTeam = Boolean(
          (user as { isSupportTeam?: boolean }).isSupportTeam
        );
      }
      if (trigger === "update" && session?.name) {
        token.name = session.name;
      }
      if (trigger === "update" && session?.image) {
        token.image = session.image;
      }
      if (trigger === "update" && session?.language) {
        token.language = session.language;
      }
      if (trigger === "update" && session?.timezone) {
        token.timezone = session.timezone;
      }
      return token;
    },
    async session({ session, token }) {
      if (token && session.user) {
        session.user.id = token.id as string;
        if (token.name) session.user.name = token.name as string;
        if (token.image) session.user.image = token.image as string;
        session.user.language = token.language;
        session.user.accountType = token.accountType;
        session.user.timezone = token.timezone;
        (session.user as { isPlatformAdmin?: boolean }).isPlatformAdmin = Boolean(
          token.isPlatformAdmin
        );
        (session.user as { isSupportTeam?: boolean }).isSupportTeam = Boolean(
          token.isSupportTeam
        );
      }
      return session;
    },
  },
  secret: process.env.NEXTAUTH_SECRET,
};
