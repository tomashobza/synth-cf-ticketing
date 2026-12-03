import "./styles.css";
import { mount } from "./app.ts";

const root = document.getElementById("app");
if (root) mount(root, window);
