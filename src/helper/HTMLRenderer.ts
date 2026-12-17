import ejs from "ejs";
import fs from "fs";
import path from "path";

export function getLocalPublicBaseUrl(req?: { socket?: { localPort?: number | undefined } | undefined }): string {
    const localPort = req?.socket?.localPort;
    if (localPort) {
        return `http://127.0.0.1:${localPort}`;
    }
    const envPort = process.env.PORT || process.env.DEVELOPMENT_PORT;
    return envPort ? `http://127.0.0.1:${envPort}` : "";
}

export function HTMLRenderer(
    filename: string,
    data?: ejs.Data
): string {
    const filePath = path.join(process.cwd(), "src", "view", filename);
    const template = fs.readFileSync(filePath, "utf-8");
    return ejs.render(template, data);
}
