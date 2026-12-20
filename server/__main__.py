"""Run the local development service. The shared installation needs a TLS proxy."""
import uvicorn

if __name__ == "__main__":
    uvicorn.run("server.api:create_app", factory=True, host="127.0.0.1", port=8000)
