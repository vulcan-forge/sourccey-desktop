"use client";
import { usePathname } from "next/navigation";
import { SideNavbar } from "@/components/Layouts/Navbar/Layout/Desktop/SideNavbar";
import { DesktopTopNavbar } from "@/components/Layouts/Navbar/Layout/Desktop/TopNavbar";
export default function DesktopLayout({ children }: { children: React.ReactNode }) {
 const path = usePathname().replace(/\/+$/, "");
 if (["/desktop", "/desktop/home"].includes(path)) return children;
 return <div className="flex h-screen flex-col overflow-hidden"><DesktopTopNavbar /><div className="flex min-h-0 flex-1"><SideNavbar /><main className="min-w-0 flex-1 overflow-auto">{children}</main></div></div>;
}
