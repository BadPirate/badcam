import { discoveryGET, discoveryOPTIONS } from "@/lib/auth/discovery"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export { discoveryGET as GET, discoveryOPTIONS as OPTIONS }
