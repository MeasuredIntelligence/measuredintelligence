class ReportError(Exception):
    """Every call of the SDK that fails raises it. Its message is a sentence of its own: what was refused or couldn't be
    done, and what to do about it."""
